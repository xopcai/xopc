import { isTerminalExecutionJobStatus } from '@xopcai/endpoint-tools-protocol';
import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import { EndpointToolExecutionError, type EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { jobEndpoint } from '../../endpoint-tools/execution-monitor.js';
import { resolveExecutionTarget } from '../../endpoint-tools/execution-router.js';
import { getEmbeddedExecutionRunId } from '../embedded/execution-context.js';
import { COMPANION_DEVICES_SETTINGS_LINK, projectRouteFailure, resolveProjectOnDesktop } from './companion-project-tools.js';
export interface CompanionCodingToolsDeps {
  runtime: EndpointToolRuntime;
  getConversationId: () => string;
}

export interface CompanionCodingToolDetails {
  executionTarget: 'local_companion';
  deviceId?: string;
  deviceName?: string;
  endpointId?: string;
  projectId?: string;
  projectLabel?: string;
  jobId?: string;
  driver?: 'claude' | 'codex';
  externalSessionId?: string;
  worktreeBranch?: string;
  needsFolderAuth?: boolean;
  settingsLink?: string;
  offlineReason?: 'offline' | 'paused' | 'screen_locked';
  suggestedActions?: Array<'resume_companion' | 'fallback_cloud_sandbox' | 'retry'>;
}

function extractJson(result: { content: Array<{ type: string; value?: unknown }> }): Record<string, unknown> {
  const first = result.content[0];
  if (first?.type === 'json' && first.value && typeof first.value === 'object') {
    return first.value as Record<string, unknown>;
  }
  return { ok: false, error: 'INVALID_DESKTOP_RESPONSE' };
}

function formatRouteFailure(
  routed: Extract<ReturnType<typeof resolveExecutionTarget>, { ok: false }>,
): AgentToolResult<CompanionCodingToolDetails> {
  const errorCode = routed.code === 'DEVICE_PAUSED'
    ? 'COMPANION_PAUSED'
    : routed.code === 'DEVICE_SCREEN_LOCKED'
      ? 'COMPANION_SCREEN_LOCKED'
      : routed.code === 'AMBIGUOUS_TARGET'
        ? 'AMBIGUOUS_TARGET'
        : routed.code === 'DEVICE_STANDBY'
          ? 'COMPANION_STANDBY'
          : 'COMPANION_OFFLINE';
  const offlineReason = routed.offlineReason === 'paused'
    ? 'paused'
    : routed.offlineReason === 'screen_locked'
      ? 'screen_locked'
      : routed.code === 'AMBIGUOUS_TARGET'
        ? undefined
        : 'offline';
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: false,
        error: errorCode,
        message: routed.message,
        ...(routed.candidates ? { candidates: routed.candidates } : {}),
      }),
    }],
    details: {
      executionTarget: 'local_companion',
      ...(offlineReason ? { offlineReason } : {}),
      ...(routed.device?.deviceId ? { deviceId: routed.device.deviceId, deviceName: routed.device.displayName } : {}),
      suggestedActions: routed.code === 'DEVICE_PAUSED'
        ? ['resume_companion', 'fallback_cloud_sandbox']
        : routed.code === 'AMBIGUOUS_TARGET'
          ? ['retry']
          : ['fallback_cloud_sandbox', 'retry'],
    },
  };
}

async function invokeDesktop(
  runtime: EndpointToolRuntime,
  endpointId: string,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const tool = runtime.registry.getTool(endpointId, toolName);
  if (!tool) {
    return {
      ok: false,
      error: 'TOOL_UNSUPPORTED',
      message: `Connected desktop does not support "${toolName}". Update XOPC Desktop to use this capability.`,
    };
  }
  try {
    const res = await runtime.invocations.invoke({
      endpointId,
      toolCallId,
      toolName,
      arguments: args,
      descriptorRevision: tool.revision ?? 'unknown',
      signal,
    });
    return extractJson(res);
  } catch (error) {
    if (error instanceof EndpointToolExecutionError && (error.code === 'ENDPOINT_OFFLINE' || error.code === 'PERMISSION_DENIED')) {
      return {
        ok: false,
        error: error.code === 'PERMISSION_DENIED' ? 'COMPANION_PERMISSION_DENIED' : 'COMPANION_OFFLINE',
        message: error.message || 'Desktop Companion disconnected while executing local coding tool.',
      };
    }
    throw error;
  }
}

const RunCodingSchema = Type.Object({
  project: Type.String({ minLength: 1, description: 'Authorized local project label or UUID (requires dev_exec + Allow Local Coding Agent).' }),
  prompt: Type.String({ minLength: 1, description: 'Clear engineering task instruction for the local coding agent.' }),
  driver: Type.Optional(Type.Union([Type.Literal('claude'), Type.Literal('codex')], { description: 'Local coding CLI to use (defaults to claude).' })),
  resumeSessionId: Type.Optional(Type.String({ description: 'Optional externalSessionId from an earlier run to continue the same local coding session.' })),
  permissionMode: Type.Optional(Type.Union([Type.Literal('plan'), Type.Literal('auto_edit'), Type.Literal('default')])),
  model: Type.Optional(Type.String()),
  isolateWorktree: Type.Optional(Type.Boolean({ description: 'Run inside an isolated Git worktree branch to keep the primary working tree clean (default true).' })),
  device: Type.Optional(Type.String()),
});

const StatusCodingSchema = Type.Object({
  jobId: Type.String({ minLength: 1 }),
  sinceSeq: Type.Optional(Type.Integer({ minimum: 0 })),
});

const JobIdSchema = Type.Object({
  jobId: Type.String({ minLength: 1, description: 'Coding job UUID returned by companion_coding_run.' }),
});

/**
 * Cloud Cell tools for delegating complex local repository engineering to the user's own
 * local Claude Code / Codex CLI running on their connected desktop/Mac, with live streaming
 * progress updates and mobile/web remote permission approval.
 */
export function createCompanionCodingTools(deps: CompanionCodingToolsDeps): AgentTool[] {
  const trackedJob = (jobId: string) => {
    const job = deps.runtime.jobs.get(jobId);
    const conversationId = deps.getConversationId();
    if (!job || job.kind !== 'coding_agent' || job.conversationId !== conversationId) {
      throw new Error('EXECUTION_JOB_NOT_FOUND');
    }
    return job;
  };
  const routeJob = (jobId: string, tool: string) => {
    const job = trackedJob(jobId);
    const conversationId = deps.getConversationId();
    const endpoint = jobEndpoint(deps.runtime, job);
    if (!endpoint) return { ok: false, code: 'DEVICE_OFFLINE', message: 'Original desktop is offline.' } as const;
    const routed = resolveExecutionTarget(deps.runtime, { conversationId, explicitDevice: endpoint,
      explicitWorkspace: job.workspaceId, requiredTool: tool });
    if (routed.ok && (routed.device.principalId !== job.deviceId || routed.endpointId !== endpoint)) {
      throw new Error('EXECUTION_DEVICE_MISMATCH');
    }
    return routed;
  };

  const runTool: AgentTool = {
    name: 'companion_coding_run',
    label: 'Run Local Coding Agent (Claude Code / Codex)',
    description:
      'Delegate a coding, refactoring, debugging, or test-writing task to the user\'s local Claude Code or Codex CLI on their connected Mac/desktop inside an authorized project. Returns a durable job ID immediately. Progress and user approvals are handled by the job card. Do not poll in a loop.',
    parameters: RunCodingSchema,
    async execute(toolCallId, raw, signal): Promise<AgentToolResult<CompanionCodingToolDetails>> {
      const params = raw as Static<typeof RunCodingSchema>;
      const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(),
        params.project, toolCallId, params.device, signal, 'desktop.coding.start');
      if (!resolved.ok) return projectRouteFailure(resolved);
      const { project } = resolved;
      const desktop = { endpointId: resolved.endpointId, displayName: resolved.deviceName, deviceId: resolved.principalId };
      const driver = params.driver ?? 'claude';
      const { jobId } = deps.runtime.jobs.create({
        conversationId: deps.getConversationId(),
        runId: getEmbeddedExecutionRunId(),
        kind: 'coding_agent',
        driver,
        title: params.prompt.slice(0, 120),
        deviceId: desktop.deviceId,
        deviceName: desktop.displayName,
        endpointId: desktop.endpointId,
        workspaceId: project.id,
        workspaceLabel: project.label,
      });
      // A reconnect or a stop may settle this job before the start reply reaches us.
      const onStart = (status: 'running' | 'failed' | 'unknown', patch?: { error?: string; worktreeBranch?: string; gitBaselineSha?: string }) => {
        const current = trackedJob(jobId);
        if (current.status !== 'created' && current.status !== 'unknown') return current;
        if (current.cancelPending) return current;
        return deps.runtime.jobs.transition(jobId, status, patch);
      };
      const startRes = await invokeDesktop(
        deps.runtime,
        desktop.endpointId,
        `${toolCallId}:start`,
        'desktop.coding.start',
        {
          jobId,
          projectId: project.id,
          driver,
          prompt: params.prompt,
          ...(params.resumeSessionId ? { resumeSessionId: params.resumeSessionId } : {}),
          ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
          ...(params.model ? { model: params.model } : {}),
          ...(params.isolateWorktree !== undefined ? { isolateWorktree: params.isolateWorktree } : {}),
        },
        signal,
      ).catch((err: unknown) => {
        onStart('unknown');
        throw err;
      });

      if (startRes.ok !== true || !startRes.result || typeof startRes.result !== 'object') {
        const startError = typeof startRes.error === 'string' ? startRes.error : '';
        if (startError === 'COMPANION_OFFLINE') {
          onStart('unknown');
        } else {
          onStart('failed', { error: startError || 'INVALID_DESKTOP_RESPONSE' });
        }
        const needsCodingAuth = startError === 'CODING_AGENT_FORBIDDEN'
          || startError === 'PROJECT_CODING_FORBIDDEN'
          || startError === 'PROJECT_CODING_DISABLED'
          || startError === 'PROJECT_EXEC_FORBIDDEN';
        const payload = needsCodingAuth
          ? {
              ...startRes,
              settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
              fallbackHint: `Guide the user to enable local coding agent permissions via ${COMPANION_DEVICES_SETTINGS_LINK}.`,
            }
          : startRes;
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          details: {
            executionTarget: 'local_companion',
            deviceName: desktop.displayName,
            endpointId: desktop.endpointId,
            jobId,
            projectId: project.id,
            projectLabel: project.label,
            driver,
            ...(needsCodingAuth ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK } : {}),
          },
        };
      }

      const started = startRes.result as { jobId: string; worktreeBranch?: string; gitBaselineSha?: string };
      if (started.jobId !== jobId) {
        onStart('unknown', { error: 'JOB_ID_MISMATCH' });
        throw new Error('JOB_ID_MISMATCH');
      }
      const job = onStart('running', {
        worktreeBranch: started.worktreeBranch, gitBaselineSha: started.gitBaselineSha,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, result: { ...started, status: job.status } }) }],
        details: { executionTarget: 'local_companion', deviceName: desktop.displayName, endpointId: desktop.endpointId,
          projectId: project.id, projectLabel: project.label, jobId, driver, worktreeBranch: started.worktreeBranch },
      };
    },
  };

  const statusTool: AgentTool = {
    name: 'companion_coding_status',
    label: 'Check Local Coding Agent Job',
    description: 'Check live status, incremental events, and diff summary of a running or finished local coding agent job on the user\'s desktop/Mac.',
    parameters: StatusCodingSchema,
    async execute(_toolCallId, raw) {
      const { jobId, sinceSeq = 0 } = raw as Static<typeof StatusCodingSchema>;
      const tracked = trackedJob(jobId);
      if (!isTerminalExecutionJobStatus(tracked.status)) await deps.runtime.executionMonitor.refresh(jobId);
      const job = trackedJob(jobId);
      const events = job.events.filter(e => e.seq >= sinceSeq).slice(0, 100);
      const nextSeq = events.length ? events[events.length - 1]!.seq + 1 : job.nextSeq;
      const result = {
        jobId, status: job.status, driver: job.driver, externalSessionId: job.externalSessionId, events,
        nextSeq, hasMore: nextSeq < job.nextSeq, summary: job.summary, error: job.error, delivery: job.delivery,
        cancelPending: job.cancelPending, cancelReceipt: job.cancelReceipt, finishedAt: job.finishedAt,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, result }) }],
        details: { executionTarget: 'local_companion', deviceName: job.deviceName, endpointId: job.endpointId, jobId },
      };
    },
  };

  const cancelTool: AgentTool = {
    name: 'companion_coding_cancel',
    label: 'Cancel Local Coding Agent Job',
    description: 'Cancel a running local coding agent job on the user\'s desktop/Mac.',
    parameters: JobIdSchema,
    async execute(_toolCallId, raw) {
      const { jobId } = raw as Static<typeof JobIdSchema>;
      const tracked = trackedJob(jobId);
      const job = await deps.runtime.executionMonitor.cancel(jobId, 'Cancelled via tool');
      const result = { jobId, status: job.status, cancelPending: job.cancelPending, cancelReceipt: job.cancelReceipt };
      return {
        content: [{ type: 'text', text: JSON.stringify({ ok: true, result }) }],
        details: { executionTarget: 'local_companion', deviceName: tracked.deviceName, endpointId: job.endpointId, jobId },
      };
    },
  };

  const diffTool: AgentTool = {
    name: 'companion_coding_diff',
    label: 'Inspect Local Coding Agent Diff',
    description: 'Return the full unified git diff and changed files produced by a local Claude Code / Codex job (including isolated worktree branches).',
    parameters: JobIdSchema,
    async execute(toolCallId, raw, signal) {
      const params = raw as Static<typeof JobIdSchema>;
      const routed = routeJob(params.jobId, 'desktop.coding.diff');
      if (!routed.ok) {
        return formatRouteFailure(routed);
      }
      const desktop = { endpointId: routed.endpointId, displayName: routed.device.displayName };
      const res = await invokeDesktop(
        deps.runtime,
        desktop.endpointId,
        toolCallId,
        'desktop.coding.diff',
        { jobId: params.jobId },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
        details: { executionTarget: 'local_companion', deviceName: desktop.displayName, endpointId: desktop.endpointId, jobId: params.jobId },
      };
    },
  };

  return [runTool, statusTool, diffTool, cancelTool];
}
