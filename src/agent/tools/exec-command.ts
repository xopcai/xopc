import { getSessionInteractionPolicy, resolveEffectiveApprovalTier } from '../session/interaction-policy.js';
import { Type } from '@sinclair/typebox';
import type {
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
} from '@earendil-works/pi-agent-core';
import { resolve } from 'node:path';
import type { TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import type { CommandIsolation } from '../commands/command-isolation.js';
import { commandRegistry, commandTimeout, type CommandStatus } from '../commands/command-registry.js';
import { asyncHandleRegistry } from '../async-handles/registry.js';
import { evaluateExecPolicy } from '../sandbox/exec-policy.js';
import { publishArtifactPaths } from './publish-artifacts.js';
import { formatSize, truncateTail } from './truncate.js';
import { runProcess } from '../../process/run-process.js';
import { readWorkspaceRevision } from '../coding/workspace-revision.js';
import { getEmbeddedCommandYieldSignal } from '../embedded/runs.js';
import { redactSensitiveOutput } from '../../utils/logger/redact.js';

const DEFAULT_MAX_OUTPUT_CHARS = 50_000;

const ExecCommandSchema = Type.Object({
  action: Type.Optional(Type.Union([
    Type.Literal('run'),
    Type.Literal('status'),
    Type.Literal('wait'),
    Type.Literal('stdin'),
    Type.Literal('resize'),
    Type.Literal('list'),
    Type.Literal('cancel'),
  ], { description: 'Default "run" (execute cmd). Other actions manage running/yielded jobs.' })),
  cmd: Type.Optional(Type.String({ description: 'Shell command for action="run" (/bin/sh on Unix, cmd.exe on Windows). Starts in workspace; use cwd instead of cd.' })),
  tty: Type.Optional(Type.Boolean({ description: 'Allocate a PTY for interactive programs.' })),
  cwd: Type.Optional(Type.String({ description: 'Working directory (relative paths resolve under workspace).' })),
  timeoutMs: Type.Optional(Type.Number({ description: 'Timeout in ms (default 1800000, max 14400000).' })),
  maxOutputChars: Type.Optional(Type.Number({ description: 'Max characters returned to the model.' })),
  yieldTimeMs: Type.Optional(Type.Number({ minimum: 0, maximum: 60000, description: 'Yield running job after wait ms (0 = immediate background). Cannot combine with outputs.' })),
  jobId: Type.Optional(Type.String({ description: 'Job ID for status/wait/stdin/resize/cancel.' })),
  waitMs: Type.Optional(Type.Number({ minimum: 0, maximum: 60000, description: 'Max wait ms for action="wait".' })),
  chars: Type.Optional(Type.String({ maxLength: 65536, description: 'Input characters for action="stdin".' })),
  end: Type.Optional(Type.Boolean({ description: 'Close stdin after writing (action="stdin").' })),
  cols: Type.Optional(Type.Integer({ minimum: 2, maximum: 1000, description: 'Terminal columns (action="resize").' })),
  rows: Type.Optional(Type.Integer({ minimum: 2, maximum: 1000, description: 'Terminal rows (action="resize").' })),
  reuseVerification: Type.Optional(Type.Boolean({ description: 'Publish outputs from an identical prior passing check without rerunning.' })),
  outputs: Type.Optional(
    Type.Array(Type.String({ minLength: 1 }), {
      maxItems: 50,
      description: 'Final user-facing files to persist after command succeeds (relative to cwd).',
    }),
  ),
});

export interface ExecCommandDetails {
  command: string;
  cwd: string;
  status: CommandStatus | 'blocked';
  id?: string;
  logPath?: string;
  logTruncated?: boolean;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
  truncatedBy?: 'lines' | 'bytes' | null;
  outputBytes: number;
  totalOutputBytes: number;
  captureTruncated: boolean;
  stdout: string;
  stderr: string;
  aggregatedOutput: string;
  failureHint?: string;
  artifacts?: TurnOutcomeDeliverable[];
  executionPerformed?: boolean;
  reusedFromToolCallId?: string;
}

export interface ExecCommandUpdateDetails {
  kind: 'command_output_delta';
  command: string;
  cwd: string;
  stream: 'stdout' | 'stderr';
  delta: string;
}

export interface CreateExecCommandToolOptions {
  /** Env var names allowed through prepareSafeToolEnv even if they match secret heuristics. */
  getCommandIsolation?: () => CommandIsolation | undefined;
  getConversationId?: () => string | undefined;
  allowOutsideWorkspace?: boolean;
  yieldOnSteer?: boolean;
  getSkillPassthroughEnvVarNames?: () => string[];
  prepareEnv?: (baseEnv: Record<string, string>, cwd: string) => Promise<Record<string, string>>;
}

type ExecCommandParams = {
  action?: 'run' | 'status' | 'wait' | 'stdin' | 'resize' | 'list' | 'cancel';
  cmd?: string;
  tty?: boolean;
  cwd?: string;
  timeoutMs?: number;
  maxOutputChars?: number;
  outputs?: string[];
  yieldTimeMs?: number;
  reuseVerification?: boolean;
  jobId?: string;
  waitMs?: number;
  chars?: string;
  end?: boolean;
  cols?: number;
  rows?: number;
};

function clampMaxOutputChars(raw: unknown): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : DEFAULT_MAX_OUTPUT_CHARS;
  return Math.max(1_000, Math.min(500_000, Math.floor(n)));
}

function commandFailureHint(details: Pick<ExecCommandDetails, 'status' | 'exitCode' | 'timedOut' | 'stderr' | 'stdout'>): string | undefined {
  if (details.status === 'success' || details.status === 'running') return undefined;
  if (details.status === 'cancelled') return 'The command was cancelled. Inspect its partial output before deciding whether to restart.';
  if (details.status === 'timed_out') {
    return 'The command timed out. Re-run a narrower command, increase timeoutMs if the long run is expected, or inspect partial output before retrying.';
  }
  if (details.exitCode !== 0 && /(?:\/bin\/sh|\bsh:).*syntax error|bad substitution/i.test(details.stderr)) {
    return 'The default shell rejected the syntax. Use portable POSIX sh commands or invoke an installed bash explicitly for Bash-only features such as process substitution. Inspect stderr, fix the command, then rerun it.';
  }
  if (details.exitCode !== 0 && details.stderr.trim()) {
    return 'The command failed. Inspect stderr first, fix the underlying issue, then re-run the narrowest relevant verification command.';
  }
  if (details.exitCode !== 0 && details.stdout.trim()) {
    return 'The command failed. Inspect stdout for the failure location, then re-run the narrowest relevant verification command.';
  }
  return 'The command failed without output. Verify the command, cwd, and required dependencies before retrying.';
}

function formatOutputForModel(
  details: ExecCommandDetails,
  maxOutputChars: number,
): { text: string; truncated: boolean; truncatedBy?: 'lines' | 'bytes' | null; outputBytes: number } {
  let prefix = '';
  if (details.timedOut) {
    prefix += `Command timed out after ${Math.round(details.durationMs / 1000)}s\n`;
  }
  if (details.exitCode !== 0 && details.exitCode != null) {
    prefix += `Command exited with code ${details.exitCode}\n`;
  }
  if (details.captureTruncated) {
    prefix += `Earlier command output was discarded from model context after ${formatSize(details.totalOutputBytes)}; showing the latest captured output.\n`;
  }

  const truncation = truncateTail(details.aggregatedOutput, {
    maxBytes: Math.min(maxOutputChars, DEFAULT_MAX_OUTPUT_CHARS),
  });
  let text = `${prefix}${truncation.content}`.trimEnd();
  if (!text) text = '(no output)';
  if (truncation.truncated) {
    text += `\n\n[Output truncated: ${formatSize(truncation.outputBytes)} of ${formatSize(truncation.totalBytes)}]`;
  }
  if (details.failureHint) {
    text += `\n\nNext action: ${details.failureHint}`;
  }
  return {
    text,
    truncated: truncation.truncated,
    truncatedBy: truncation.truncatedBy,
    outputBytes: truncation.outputBytes,
  };
}

export function createExecCommandTool(
  workspaceCwd: string,
  options?: CreateExecCommandToolOptions,
): AgentTool {
  const successfulChecks = new Map<string, { revision: string; toolCallId: string; details: ExecCommandDetails }>();
  return {
    name: 'exec_command',
    description: [
      'Run shell commands for code inspection, builds, tests, type checks, and verification.',
      'Unix and Docker use /bin/sh, not your interactive shell. Do not use Bash process substitution <(...) or other Bash-only syntax unless invoking an installed bash explicitly. Prefer separate portable commands or a script file. Windows hosts use cmd.exe.',
      'Use apply_patch for file edits; do not edit files by shell redirection unless explicitly necessary.',
      'Relative cwd values resolve under the current agent workspace.',
      'Use a fresh output directory with mkdir -p. Avoid destructive cleanup such as rm -rf on variable paths; blocked cleanup should be removed, never disguised or moved to bypass policy. A syntax preflight on Unix host commands prevents partial writes from malformed shell syntax.',
      'Default delivery is a workspace link. For requested downloads, add outputs to a necessary check. After it passed, use reuseVerification:true with the same cmd/cwd and outputs to publish without executing again; never rerun solely for attachments. Successful receipts need no republishing.',
    ].join(' '),
    parameters: ExecCommandSchema,
    label: 'Run Command',
    mutationScope: 'unknown',
    supportsParallel: false,
    idempotent: false,
    finalGuardRelevant: true,

    async execute(
      toolCallId: string,
      params: ExecCommandParams,
      signal?: AbortSignal,
      onUpdate?: AgentToolUpdateCallback<ExecCommandUpdateDetails>,
    ): Promise<AgentToolResult<ExecCommandDetails>> {
      const owner = options?.getConversationId?.() ?? workspaceCwd;
      const action = params.action ?? 'run';
      if (action !== 'run') {
        const registry = commandRegistry();
        const jsonResult = (value: unknown) => ({
          content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
          details: (Array.isArray(value) ? { jobs: value } : value) as unknown as ExecCommandDetails,
        });
        if (action === 'list') return jsonResult(registry.list(owner));
        const jobId = params.jobId?.trim();
        if (!jobId) return jsonResult({ status: 'failed', error: `jobId is required for action="${action}"` });
        if (action === 'resize') {
          if (typeof params.cols !== 'number' || typeof params.rows !== 'number') {
            return jsonResult({ status: 'failed', error: 'cols and rows are required for action="resize"' });
          }
          if (!registry.resize(owner, jobId, params.cols, params.rows)) throw new Error('Terminal job not found');
        }
        if (action === 'stdin') {
          if (typeof params.chars !== 'string') {
            return jsonResult({ status: 'failed', error: 'chars is required for action="stdin"' });
          }
          if (!registry.write(owner, jobId, params.chars, params.end)) {
            return jsonResult({ status: 'failed', error: 'Job is unavailable or stdin is closed' });
          }
        }
        const releaseConsumer = action === 'wait' || action === 'cancel'
          ? asyncHandleRegistry().beginConsuming(owner, [jobId])
          : undefined;
        let job;
        try {
          job = action === 'wait'
            ? await registry.wait(owner, jobId, params.waitMs, signal, getEmbeddedCommandYieldSignal())
            : action === 'cancel'
              ? await registry.cancel(owner, jobId)
              : registry.get(owner, jobId);
          if (job && job.status !== 'running') {
            asyncHandleRegistry().acknowledge(owner, [jobId]);
          }
        } finally {
          releaseConsumer?.();
        }
        return jsonResult(job ?? { status: 'failed', error: 'Managed job not found' });
      }
      const interaction = getSessionInteractionPolicy(owner);
      if ((interaction.mode === 'plan' || interaction.access === 'read-only') && (params.outputs?.length || params.reuseVerification)) throw new Error('Artifact publishing is disabled in Plan and read-only modes.');
      const command = (params.cmd ?? '').trim();
      if (params.yieldTimeMs !== undefined && params.outputs?.length) throw new Error('yieldTimeMs cannot be combined with outputs; publish files after the job completes.');
      if (!command) {
        return {
          content: [{ type: 'text', text: 'Error: cmd is required' }],
          details: {
            command,
            cwd: workspaceCwd,
            status: 'failed',
            exitCode: null,
            durationMs: 0,
            timedOut: false,
            truncated: false,
            outputBytes: 0,
            totalOutputBytes: 0,
            captureTruncated: false,
            stdout: '',
            stderr: 'cmd is required',
            aggregatedOutput: 'cmd is required',
            failureHint: 'Provide a non-empty cmd value.',
          },
        };
      }

      const requestedCwd = params.cwd?.trim()
        ? resolve(workspaceCwd, params.cwd.trim())
        : workspaceCwd;
      const passthroughNames = options?.getSkillPassthroughEnvVarNames?.() ?? [];
      const isolation = options?.getCommandIsolation?.();
      const approvalTier = resolveEffectiveApprovalTier(interaction);
      const policy = evaluateExecPolicy({
        command,
        cwd: requestedCwd,
        workspaceRoot: workspaceCwd,
        allowOutsideWorkspace: (options?.allowOutsideWorkspace || approvalTier === 'full') && isolation?.mode !== 'docker'
          && interaction.mode !== 'plan' && interaction.access !== 'read-only' && interaction.sandbox !== 'workspace-write',
        allowedEnvVars: passthroughNames,
      });
      if (!policy.allowed) {
        const recovery = policy.blockedBy === 'cwd'
          ? `Current session workspace: ${workspaceCwd}\nUse the default directory: omit cwd or specify a permitted directory.`
          : 'Remove destructive cleanup and use a fresh output directory with mkdir -p, or narrow the operation.';
        const text = `Sandbox blocked command: ${policy.reason}\nNothing was executed. ${recovery}\nDo not repeat unchanged or rephrase the blocked operation to bypass policy.`;
        return {
          content: [{ type: 'text', text }],
          details: {
            command: redactSensitiveOutput(command),
            cwd: requestedCwd,
            status: 'blocked',
            exitCode: null,
            durationMs: 0,
            timedOut: false,
            truncated: false,
            outputBytes: Buffer.byteLength(text),
            totalOutputBytes: Buffer.byteLength(text),
            captureTruncated: false,
            stdout: '',
            stderr: text,
            aggregatedOutput: text,
            failureHint: policy.blockedBy === 'cwd'
              ? recovery
              : 'Use a narrower workspace-safe command or inspect files with read/search tools instead.',
          },
        };
      }

      const timeoutMs = commandTimeout(params.timeoutMs, policy.timeoutMs);
      const maxOutputChars = clampMaxOutputChars(params.maxOutputChars);
      if (process.platform !== 'win32' && isolation?.mode !== 'docker') {
        const started = performance.now();
        const syntax = await runProcess({ program: '/bin/sh', args: ['-n', '-c', command], cwd: policy.effectiveCwd,
          env: policy.sanitizedEnv, timeoutMs: 5000, maxOutputBytes: 8000, signal, terminationPolicy: 'tree' });
        if (syntax.exitCode !== 0) {
          const details: ExecCommandDetails = { command: redactSensitiveOutput(command), cwd: policy.effectiveCwd, status: syntax.timedOut ? 'timed_out' : 'failed',
            exitCode: syntax.exitCode, durationMs: performance.now() - started, timedOut: syntax.timedOut,
            truncated: false, outputBytes: Buffer.byteLength(syntax.stderr), totalOutputBytes: Buffer.byteLength(syntax.stderr),
            captureTruncated: syntax.outputTruncated, stdout: '', stderr: syntax.stderr, aggregatedOutput: syntax.stderr,
            failureHint: 'Shell syntax preflight failed; nothing was executed. Use portable POSIX sh syntax (for example diff file1 file2), or explicitly invoke an installed bash for Bash syntax. Fix the command; no side effects need replaying.' };
          return { content: [{ type: 'text', text: formatOutputForModel(details, maxOutputChars).text }], details };
        }
      }
      const checkKey = JSON.stringify([policy.effectiveCwd, command]);
      if (params.reuseVerification) {
        signal?.throwIfAborted();
        const previous = successfulChecks.get(checkKey);
        const revision = await readWorkspaceRevision(workspaceCwd);
        if (!params.outputs?.length || isolation || !revision || previous?.revision !== revision) {
          throw new Error('Nothing executed or published: no reusable successful check at this workspace revision. Use an existing artifact receipt, publish_artifacts, or perform necessary fresh verification.');
        }
        const artifacts = await publishArtifactPaths({ paths: params.outputs, baseDir: policy.effectiveCwd, workspaceRoot: workspaceCwd, toolCallId });
        return { content: [{ type: 'text', text: `No command executed. Reused successful check ${previous.toolCallId} at unchanged revision ${revision}. Artifacts: ${artifacts.filter(item => item.availability === 'available').length} published.` }],
          details: { ...previous.details, id: undefined, durationMs: 0, stdout: '', stderr: '', aggregatedOutput: '',
            executionPerformed: false, reusedFromToolCallId: previous.toolCallId, artifacts } };
      }
      const runtimeEnv = options?.prepareEnv
        ? await options.prepareEnv(policy.sanitizedEnv, policy.effectiveCwd)
        : policy.sanitizedEnv;
      const registry = commandRegistry();
      const yieldSignal = params.outputs?.length || options?.yieldOnSteer === false ? undefined : getEmbeddedCommandYieldSignal();
      let forwardOutput = onUpdate;
      successfulChecks.delete(checkKey);
      let commandResult = await registry.start({
        workspace: workspaceCwd, isolation, tty: params.tty,
        owner, command, cwd: policy.effectiveCwd, env: { ...runtimeEnv, COLUMNS: '200' },
        timeoutMs, maxOutputChars, signal,
        snapshot: true,
        onOutput: (stream, delta) => forwardOutput?.({ content: [],
          details: { kind: 'command_output_delta', command: redactSensitiveOutput(command), cwd: policy.effectiveCwd, stream, delta } }),
      });
      try {
        do {
          commandResult = (await registry.wait(owner, commandResult.id, params.yieldTimeMs ?? 60_000, signal, yieldSignal))!;
          signal?.throwIfAborted();
        } while (params.yieldTimeMs === undefined && commandResult.status === 'running' && !yieldSignal?.aborted);
      } catch (error) {
        if (!signal?.aborted) throw error;
        commandResult = (await registry.cancel(owner, commandResult.id))!;
      } finally {
        forwardOutput = undefined;
      }
      const baseDetails: ExecCommandDetails = {
        ...commandResult, truncated: false, outputBytes: Buffer.byteLength(commandResult.aggregatedOutput),
      };
      baseDetails.failureHint = commandFailureHint(baseDetails);
      const formatted = formatOutputForModel(baseDetails, maxOutputChars);
      const details = { ...baseDetails, truncated: formatted.truncated, truncatedBy: formatted.truncatedBy, outputBytes: formatted.outputBytes };
      let resultText = formatted.text;
      if (details.status === 'running') {
        asyncHandleRegistry().trackCommand(owner, commandResult, { detached: true });
        resultText += `\n\nCommand is running (jobId: ${details.id}). Use wait_async to wait for completion (you will also be notified when it finishes), or exec_command(action="status"|"wait"|"stdin"|"resize"|"cancel", jobId=${JSON.stringify(details.id)}).`;
      }
      if (details.logPath) resultText += `\n\nLog: ${details.logPath}${details.logTruncated ? ' (truncated)' : ''}`;
      if (details.status === 'success' && !isolation) {
        const revision = await readWorkspaceRevision(workspaceCwd);
        if (revision) successfulChecks.set(checkKey, { revision, toolCallId, details });
      }
      if (details.status === 'success' && params.outputs?.length) {
        details.artifacts = await publishArtifactPaths({ paths: params.outputs, baseDir: policy.effectiveCwd, workspaceRoot: workspaceCwd, toolCallId });
        const published = details.artifacts.filter(item => item.availability === 'available').length;
        const failed = details.artifacts.length - published;
        resultText += `\n\nArtifacts: ${published} published${failed > 0 ? `, ${failed} failed` : ''}.`;
        resultText += `\n${details.artifacts.map(item => `${JSON.stringify(item.title)}: ${item.availability}`).join('\n')}`;
      }
      return { content: [{ type: 'text', text: resultText }], details };
    },
  } as any;
}
