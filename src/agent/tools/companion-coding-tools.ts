import { createHash } from 'node:crypto';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { resolveHybridCompanionViews } from '../../endpoint-tools/hybrid-companion-context.js';
import { getEmbeddedExecutionRunId } from '../embedded/execution-context.js';
import type { GatewayClarifyRequestFn } from './clarify-tool.js';

export interface CompanionCodingToolsDeps {
  runtime: EndpointToolRuntime;
  getConversationId: () => string;
  requestClarification?: GatewayClarifyRequestFn;
  pollIntervalMs?: number;
  maxWaitMs?: number;
}

export interface CompanionCodingToolDetails {
  executionTarget: 'local_companion';
  deviceName?: string;
  endpointId?: string;
  projectId?: string;
  projectLabel?: string;
  jobId?: string;
  driver?: 'claude' | 'codex';
  externalSessionId?: string;
  worktreeBranch?: string;
}

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function extractJson(result: { content: Array<{ type: string; value?: unknown }> }): Record<string, unknown> {
  const first = result.content[0];
  if (first?.type === 'json' && first.value && typeof first.value === 'object') {
    return first.value as Record<string, unknown>;
  }
  return { ok: false, error: 'INVALID_DESKTOP_RESPONSE' };
}

function findCodingDesktop(runtime: EndpointToolRuntime, preferredDevice?: string) {
  const desktops = runtime.registry
    .list()
    .filter((ep) => ep.kind === 'desktop' && ep.tools.some((t) => t.descriptor.name === 'desktop.coding.start'));
  if (desktops.length === 0) return null;
  if (preferredDevice?.trim()) {
    const q = preferredDevice.trim().toLowerCase();
    const match = desktops.find(
      (ep) => ep.endpointId === preferredDevice.trim() || ep.displayName.toLowerCase().includes(q),
    );
    if (match) return match;
  }
  return desktops[0]!;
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
  const res = await runtime.invocations.invoke({
    endpointId,
    toolCallId,
    toolName,
    arguments: args,
    descriptorRevision: tool?.revision ?? 'unknown',
    signal,
  });
  return extractJson(res);
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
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
  device: Type.Optional(Type.String()),
});

const CancelCodingSchema = Type.Object({
  jobId: Type.String({ minLength: 1 }),
  device: Type.Optional(Type.String()),
});

const RespondCodingPermissionSchema = Type.Object({
  jobId: Type.String({ minLength: 1 }),
  requestId: Type.String({ minLength: 1 }),
  decision: Type.Union([Type.Literal('approve'), Type.Literal('deny')]),
  device: Type.Optional(Type.String()),
});

/**
 * Cloud Cell tools for delegating complex local repository engineering to the user's own
 * local Claude Code / Codex CLI running on their connected desktop/Mac, with live streaming
 * progress updates and mobile/web remote permission approval.
 */
export function createCompanionCodingTools(deps: CompanionCodingToolsDeps): AgentTool[] {
  const pollIntervalMs = deps.pollIntervalMs ?? 1_500;
  const maxWaitMs = deps.maxWaitMs ?? 10 * 60_000;

  const runTool: AgentTool = {
    name: 'companion_coding_run',
    label: 'Run Local Coding Agent (Claude Code / Codex)',
    description:
      'Delegate a coding, refactoring, debugging, or test-writing task to the user\'s local Claude Code or Codex CLI on their connected Mac/desktop inside an authorized project. Streams live progress, forwards tool permission prompts to the user\'s phone/web chat, and returns final summary + git diff.',
    parameters: RunCodingSchema,
    async execute(toolCallId, raw, signal, onUpdate): Promise<AgentToolResult<CompanionCodingToolDetails>> {
      const params = raw as Static<typeof RunCodingSchema>;
      const desktop = findCodingDesktop(deps.runtime, params.device);
      if (!desktop) {
        const views = resolveHybridCompanionViews(deps.runtime);
        const hint = views.find((v) => v.paused)
          ? 'Desktop Companion is paused (Kill Switch active).'
          : 'No desktop companion with local coding support is online. Offer to wait for the Mac to reconnect or clone a GitHub repo into Cloud Sandbox.';
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'COMPANION_OFFLINE', message: hint }) }],
          details: { executionTarget: 'local_companion' },
        };
      }

      // Resolve project label or UUID via live mounts
      const mountsRes = await invokeDesktop(deps.runtime, desktop.endpointId, `${toolCallId}:mounts`, 'desktop.project.list_mounts', {}, signal);
      const projects = mountsRes.ok === true && mountsRes.result && typeof mountsRes.result === 'object'
        ? ((mountsRes.result as { projects?: Array<{ id: string; label: string; tier: string; allowCodingAgent?: boolean }> }).projects ?? [])
        : [];
      const needle = params.project.trim().toLowerCase();
      const project = UUID_RE.test(params.project.trim())
        ? projects.find((p) => p.id.toLowerCase() === needle)
        : projects.find((p) => p.label.toLowerCase() === needle)
          ?? projects.find((p) => p.label.toLowerCase().includes(needle));
      if (!project) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: false,
              error: 'PROJECT_NOT_FOUND',
              message: `Project "${params.project}" not found on ${desktop.displayName}. Available: ${projects.map((p) => p.label).join(', ') || 'none'}.`,
            }),
          }],
          details: { executionTarget: 'local_companion', deviceName: desktop.displayName, endpointId: desktop.endpointId },
        };
      }

      const driver = params.driver ?? 'claude';
      const startRes = await invokeDesktop(
        deps.runtime,
        desktop.endpointId,
        `${toolCallId}:start`,
        'desktop.coding.start',
        {
          projectId: project.id,
          driver,
          prompt: params.prompt,
          ...(params.resumeSessionId ? { resumeSessionId: params.resumeSessionId } : {}),
          ...(params.permissionMode ? { permissionMode: params.permissionMode } : {}),
          ...(params.model ? { model: params.model } : {}),
          ...(params.isolateWorktree !== undefined ? { isolateWorktree: params.isolateWorktree } : {}),
        },
        signal,
      );

      if (startRes.ok !== true || !startRes.result || typeof startRes.result !== 'object') {
        return {
          content: [{ type: 'text', text: JSON.stringify(startRes) }],
          details: {
            executionTarget: 'local_companion',
            deviceName: desktop.displayName,
            endpointId: desktop.endpointId,
            projectId: project.id,
            projectLabel: project.label,
            driver,
          },
        };
      }

      const started = startRes.result as { jobId: string; worktreeBranch?: string };
      const jobId = started.jobId;
      let nextSeq = 0;
      const deadline = Date.now() + maxWaitMs;
      let pollIndex = 0;

      while (Date.now() < deadline) {
        if (signal?.aborted) {
          await invokeDesktop(deps.runtime, desktop.endpointId, `${toolCallId}:cancel`, 'desktop.coding.control', {
            jobId,
            action: 'cancel',
          }).catch(() => {});
          return {
            content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'CANCELLED', jobId }) }],
            details: {
              executionTarget: 'local_companion',
              deviceName: desktop.displayName,
              endpointId: desktop.endpointId,
              projectId: project.id,
              projectLabel: project.label,
              jobId,
              driver,
            },
          };
        }

        const statusRes = await invokeDesktop(
          deps.runtime,
          desktop.endpointId,
          `${toolCallId}:poll:${pollIndex++}`,
          'desktop.coding.status',
          { jobId, sinceSeq: nextSeq },
          signal,
        );

        if (statusRes.ok !== true || !statusRes.result || typeof statusRes.result !== 'object') {
          return {
            content: [{ type: 'text', text: JSON.stringify({ ...statusRes, jobId }) }],
            details: {
              executionTarget: 'local_companion',
              deviceName: desktop.displayName,
              endpointId: desktop.endpointId,
              projectId: project.id,
              projectLabel: project.label,
              jobId,
              driver,
            },
          };
        }

        const state = statusRes.result as {
          status: string;
          nextSeq: number;
          events?: Array<{ seq: number; kind: string; text: string; toolName?: string }>;
          pendingPermission?: { requestId: string; toolName: string; summary: string };
          externalSessionId?: string;
          worktreeBranch?: string;
          summary?: string;
          gitDiffStat?: string;
          changedFiles?: string[];
          error?: string;
        };

        nextSeq = state.nextSeq;
        if (state.events?.length && onUpdate) {
          const latest = state.events[state.events.length - 1]!;
          onUpdate({
            content: [{ type: 'text', text: `[${desktop.displayName} · ${project.label} · ${driver}] ${latest.text}` }],
            details: {
              executionTarget: 'local_companion',
              deviceName: desktop.displayName,
              endpointId: desktop.endpointId,
              projectId: project.id,
              projectLabel: project.label,
              jobId,
              driver,
              worktreeBranch: state.worktreeBranch ?? started.worktreeBranch,
            },
          });
        }

        if (state.status === 'waiting_permission' && state.pendingPermission) {
          const pending = state.pendingPermission;
          const runId = getEmbeddedExecutionRunId();
          if (deps.requestClarification && runId) {
            const approvalKey = createHash('sha256')
              .update(JSON.stringify(['companion.coding.permission', jobId, pending.requestId]))
              .digest('hex');
            const clarification = await deps.requestClarification(
              { conversationId: deps.getConversationId(), runId, toolCallId: `${toolCallId}:perm:${pending.requestId}` },
              {
                kind: 'approval',
                approvalKey,
                question: `Allow local ${driver} on ${desktop.displayName} (${project.label}) to run \`${pending.summary}\`?`,
                approval: {
                  operation: `Local ${driver} tool permission`,
                  target: `${desktop.displayName} · ${project.label}`,
                  impact: pending.summary.slice(0, 500),
                  riskTier: 'tier2',
                  allowedDecisions: ['approve', 'deny'],
                },
              },
            );
            if (clarification.status === 'waiting') {
              return {
                content: [{
                  type: 'text',
                  text: JSON.stringify({
                    ok: false,
                    error: 'PERMISSION_WAITING',
                    jobId,
                    pendingPermission: pending,
                    message: `Waiting for user permission decision on mobile/web for local ${driver}. End this turn now; once the user replies, call companion_coding_respond with jobId "${jobId}" and requestId "${pending.requestId}" (then poll companion_coding_status).`,
                  }),
                }],
                details: {
                  executionTarget: 'local_companion',
                  deviceName: desktop.displayName,
                  endpointId: desktop.endpointId,
                  projectId: project.id,
                  projectLabel: project.label,
                  jobId,
                  driver,
                },
              };
            }
            const allow = clarification.status === 'answered'
              && (clarification.answer === 'approve' || clarification.answer?.toLowerCase().includes('allow'));
            await invokeDesktop(deps.runtime, desktop.endpointId, `${toolCallId}:resp:${pending.requestId}`, 'desktop.coding.control', {
              jobId,
              action: allow ? 'approve_permission' : 'deny_permission',
              requestId: pending.requestId,
            }, signal);
          } else {
            await invokeDesktop(deps.runtime, desktop.endpointId, `${toolCallId}:deny:${pending.requestId}`, 'desktop.coding.control', {
              jobId,
              action: 'deny_permission',
              requestId: pending.requestId,
            }, signal);
          }
        }

        if (state.status === 'completed' || state.status === 'failed' || state.status === 'cancelled') {
          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                ok: state.status === 'completed',
                jobId,
                driver,
                status: state.status,
                deviceName: desktop.displayName,
                projectLabel: project.label,
                ...(state.worktreeBranch ? { worktreeBranch: state.worktreeBranch } : {}),
                ...(state.externalSessionId ? { externalSessionId: state.externalSessionId } : {}),
                ...(state.summary ? { summary: state.summary } : {}),
                ...(state.gitDiffStat ? { gitDiffStat: state.gitDiffStat } : {}),
                ...(state.changedFiles ? { changedFiles: state.changedFiles } : {}),
                ...(state.error ? { error: state.error } : {}),
              }),
            }],
            details: {
              executionTarget: 'local_companion',
              deviceName: desktop.displayName,
              endpointId: desktop.endpointId,
              projectId: project.id,
              projectLabel: project.label,
              jobId,
              driver,
              externalSessionId: state.externalSessionId,
              worktreeBranch: state.worktreeBranch,
            },
          };
        }

        await sleep(pollIntervalMs, signal);
      }

      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            ok: true,
            status: 'running',
            jobId,
            message: `Local ${driver} job is still running on ${desktop.displayName}. Use companion_coding_status with jobId "${jobId}" to check progress.`,
          }),
        }],
        details: {
          executionTarget: 'local_companion',
          deviceName: desktop.displayName,
          endpointId: desktop.endpointId,
          projectId: project.id,
          projectLabel: project.label,
          jobId,
          driver,
        },
      };
    },
  };

  const statusTool: AgentTool = {
    name: 'companion_coding_status',
    label: 'Check Local Coding Agent Job',
    description: 'Check live status, incremental events, and diff summary of a running or finished local coding agent job on the user\'s desktop/Mac.',
    parameters: StatusCodingSchema,
    async execute(toolCallId, raw, signal) {
      const params = raw as Static<typeof StatusCodingSchema>;
      const desktop = findCodingDesktop(deps.runtime, params.device);
      if (!desktop) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'COMPANION_OFFLINE' }) }],
          details: { executionTarget: 'local_companion' },
        };
      }
      const res = await invokeDesktop(
        deps.runtime,
        desktop.endpointId,
        toolCallId,
        'desktop.coding.status',
        { jobId: params.jobId, ...(params.sinceSeq !== undefined ? { sinceSeq: params.sinceSeq } : {}) },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
        details: { executionTarget: 'local_companion', deviceName: desktop.displayName, endpointId: desktop.endpointId, jobId: params.jobId },
      };
    },
  };

  const cancelTool: AgentTool = {
    name: 'companion_coding_cancel',
    label: 'Cancel Local Coding Agent Job',
    description: 'Cancel a running local coding agent job on the user\'s desktop/Mac.',
    parameters: CancelCodingSchema,
    async execute(toolCallId, raw, signal) {
      const params = raw as Static<typeof CancelCodingSchema>;
      const desktop = findCodingDesktop(deps.runtime, params.device);
      if (!desktop) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'COMPANION_OFFLINE' }) }],
          details: { executionTarget: 'local_companion' },
        };
      }
      const res = await invokeDesktop(
        deps.runtime,
        desktop.endpointId,
        toolCallId,
        'desktop.coding.control',
        { jobId: params.jobId, action: 'cancel' },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
        details: { executionTarget: 'local_companion', deviceName: desktop.displayName, endpointId: desktop.endpointId, jobId: params.jobId },
      };
    },
  };

  const respondTool: AgentTool = {
    name: 'companion_coding_respond',
    label: 'Respond to Local Coding Agent Permission',
    description: 'Deliver the user\'s approve or deny decision to a waiting local Claude Code / Codex job after mobile/web clarification resumes.',
    parameters: RespondCodingPermissionSchema,
    async execute(toolCallId, raw, signal) {
      const params = raw as Static<typeof RespondCodingPermissionSchema>;
      const desktop = findCodingDesktop(deps.runtime, params.device);
      if (!desktop) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'COMPANION_OFFLINE' }) }],
          details: { executionTarget: 'local_companion' },
        };
      }
      const res = await invokeDesktop(
        deps.runtime,
        desktop.endpointId,
        toolCallId,
        'desktop.coding.control',
        {
          jobId: params.jobId,
          action: params.decision === 'approve' ? 'approve_permission' : 'deny_permission',
          requestId: params.requestId,
        },
        signal,
      );
      return {
        content: [{ type: 'text', text: JSON.stringify(res) }],
        details: { executionTarget: 'local_companion', deviceName: desktop.displayName, endpointId: desktop.endpointId, jobId: params.jobId },
      };
    },
  };

  return [runTool, statusTool, respondTool, cancelTool];
}
