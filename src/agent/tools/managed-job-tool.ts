import { resolve } from 'node:path';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import type { CommandIsolation } from '../commands/command-isolation.js';
import { commandRegistry, commandTimeout } from '../commands/command-registry.js';
import { asyncHandleRegistry } from '../async-handles/registry.js';
import { getSessionInteractionPolicy } from '../session/interaction-policy.js';
import { evaluateExecPolicy } from '../sandbox/exec-policy.js';
import { getEmbeddedCommandYieldSignal } from '../embedded/runs.js';

const ManagedJobSchema = Type.Union([
  Type.Object({ action: Type.Literal('start'), command: Type.String({ minLength: 1 }), cwd: Type.Optional(Type.String()), tty: Type.Optional(Type.Boolean()), maxRuntimeMs: Type.Optional(Type.Number()) }),
  Type.Object({ action: Type.Literal('status'), jobId: Type.String() }),
  Type.Object({ action: Type.Literal('wait'), jobId: Type.String(), waitMs: Type.Optional(Type.Number({ minimum: 0, maximum: 60000 })) }),
  Type.Object({ action: Type.Literal('stdin'), jobId: Type.String(), chars: Type.String({ maxLength: 65536 }), end: Type.Optional(Type.Boolean()) }),
  Type.Object({ action: Type.Literal('resize'), jobId: Type.String(), cols: Type.Integer({ minimum: 2, maximum: 1000 }), rows: Type.Integer({ minimum: 2, maximum: 1000 }) }),
  Type.Object({ action: Type.Literal('list') }),
  Type.Object({ action: Type.Literal('cancel'), jobId: Type.String() }),
], { type: 'object' });

function result(value: unknown): AgentToolResult<Record<string, unknown>> {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    details: Array.isArray(value) ? { jobs: value } : value as Record<string, unknown> };
}

export function createManagedJobTool(
  workspace: string,
  getConversationId: () => string | undefined,
  getSkillPassthroughEnvVarNames?: () => string[],
  prepareEnv?: (baseEnv: Record<string, string>, cwd: string) => Promise<Record<string, string>>,
  getCommandIsolation?: () => CommandIsolation | undefined,
  allowOutsideWorkspace = false,
): AgentTool {
  return {
    name: 'managed_job', label: 'Managed Job',
    description: 'Manage shell jobs, including jobs yielded by exec_command. Start returns an id; wait returns on completion, a user steer, or after at most 60s; stdin writes input; tty:true allocates a terminal and resize changes its dimensions; status/list/cancel inspect or stop jobs. Completed output and logs survive restart. Interrupted jobs require inspection before restart.',
    parameters: ManagedJobSchema,
    supportsParallel: true, idempotent: false,
    async execute(_toolCallId: string, input: Static<typeof ManagedJobSchema>, signal?: AbortSignal) {
      const owner = getConversationId() ?? workspace;
      const registry = commandRegistry();
      if (input.action === 'list') return result(registry.list(owner));
      if (input.action !== 'start') {
        if (input.action === 'resize' && !registry.resize(owner, input.jobId, input.cols, input.rows)) throw new Error('Terminal job not found');
        if (input.action === 'stdin' && !registry.write(owner, input.jobId, input.chars, input.end)) {
          return result({ status: 'failed', error: 'Job is unavailable or stdin is closed' });
        }
        const releaseConsumer = input.action === 'wait' || input.action === 'cancel'
          ? asyncHandleRegistry().beginConsuming(owner, [input.jobId])
          : undefined;
        let job;
        try {
          job = input.action === 'wait' ? await registry.wait(owner, input.jobId, input.waitMs, signal, getEmbeddedCommandYieldSignal())
            : input.action === 'cancel' ? await registry.cancel(owner, input.jobId) : registry.get(owner, input.jobId);
          if (job && job.status !== 'running') {
            asyncHandleRegistry().acknowledge(owner, [input.jobId]);
          }
        } finally {
          releaseConsumer?.();
        }
        return result(job ?? { status: 'failed', error: 'Managed job not found' });
      }
      const command = input.command.trim();
      if (!command) return result({ status: 'failed', error: 'command is required' });
      const isolation = getCommandIsolation?.();
      const interaction = getSessionInteractionPolicy(owner);
      const policy = evaluateExecPolicy({
        workspaceRoot: workspace, command, cwd: resolve(workspace, input.cwd?.trim() || '.'),
        allowedEnvVars: getSkillPassthroughEnvVarNames?.() ?? [],
        allowOutsideWorkspace: allowOutsideWorkspace && isolation?.mode !== 'docker'
          && interaction.mode !== 'plan' && interaction.access !== 'read-only' && interaction.sandbox !== 'workspace-write',
      });
      if (!policy.allowed) return result({ status: 'blocked', error: `Command blocked: ${policy.reason}` });
      const env = prepareEnv ? await prepareEnv(policy.sanitizedEnv, policy.effectiveCwd) : policy.sanitizedEnv;
      const started = await registry.start({ owner, command, cwd: policy.effectiveCwd, env: { ...env, COLUMNS: '200' },
        tty: input.tty, workspace, isolation, timeoutMs: commandTimeout(input.maxRuntimeMs, policy.timeoutMs), snapshot: true, signal });
      asyncHandleRegistry().trackCommand(owner, started, { detached: true });
      return result(started);
    },
  } as AgentTool;
}
