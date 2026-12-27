import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { EndpointToolDefinition } from '@xopcai/endpoint-tools-client';
import {
  desktopCodingDescriptors,
  desktopCodingDriverSchema,
  desktopCodingPermissionModeSchema,
  type DesktopCodingDriver,
  type DesktopCodingJobStatus,
  type DesktopCodingPermissionMode,
} from '@xopcai/endpoint-tools-protocol';

import type { ProjectAuditEntry, ProjectMountStore } from '../files/project-mount-store.js';

const execFileAsync = promisify(execFile);

const MAX_EVENTS_IN_MEMORY = 400;
const MAX_CONCURRENT_JOBS = 2;
const MAX_RETAINED_FINISHED_JOBS = 30;
const DEFAULT_JOB_TIMEOUT_MS = 15 * 60_000;
const XOPC_INTERNAL_ENV_RE = /^XOPC_(?:CLOUD_|MODEL_|EDGE_|INTERNAL_|GATEWAY_TOKEN|AUTH_)/i;

export interface LocalCodingEvent {
  seq: number;
  ts: number;
  kind: 'status' | 'text' | 'tool_start' | 'tool_result' | 'permission_request' | 'error';
  text: string;
  toolName?: string;
}

export interface LocalCodingPendingPermission {
  requestId: string;
  toolName: string;
  summary: string;
  rawInput?: Record<string, unknown>;
}

interface ActiveCodingJob {
  jobId: string;
  projectId: string;
  projectLabel: string;
  repoRoot: string;
  driver: DesktopCodingDriver;
  status: DesktopCodingJobStatus;
  cwd: string;
  worktreeBranch?: string;
  gitBaselineSha?: string;
  startedAt: number;
  finishedAt?: number;
  externalSessionId?: string;
  events: LocalCodingEvent[];
  nextSeq: number;
  pendingPermission?: LocalCodingPendingPermission;
  summaryChunks: string[];
  gitDiffStat?: string;
  changedFiles?: string[];
  error?: string;
  child?: ChildProcess;
  timeoutTimer?: ReturnType<typeof setTimeout>;
  finalized?: boolean;
  journalPath: string;
}

export interface LocalCodingRunnerOptions {
  projectMountStore: ProjectMountStore;
  jobsDir: () => string;
  onAudit?: (entry: ProjectAuditEntry) => void;
  /** Optional custom spawner / binary resolver for unit tests. */
  resolveBinary?: (driver: DesktopCodingDriver) => Promise<{ available: boolean; command: string; version?: string }>;
  spawnImpl?: typeof spawn;
  jobTimeoutMs?: number;
}

function jsonOk(result: Record<string, unknown>) {
  return { content: [{ type: 'json' as const, value: { ok: true, result } }] };
}

function jsonErr(error: string, message?: string) {
  return {
    content: [
      {
        type: 'json' as const,
        value: { ok: false, error, ...(message ? { message: message.slice(0, 1000) } : {}) },
      },
    ],
  };
}

function buildCodingChildEnv(cwd: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    // Strip xopc internal gateway/cloud tokens while preserving user's local CLI auth (HOME/PATH/etc.)
    if (XOPC_INTERNAL_ENV_RE.test(key)) continue;
    env[key] = val;
  }
  env.PWD = cwd;
  return env;
}

async function defaultResolveBinary(
  driver: DesktopCodingDriver,
): Promise<{ available: boolean; command: string; version?: string }> {
  const cmd = driver === 'claude' ? 'claude' : 'codex';
  try {
    const { stdout } = await execFileAsync(cmd, ['--version'], {
      timeout: 5_000,
      maxBuffer: 16 * 1024,
    });
    const version = stdout.trim().split('\n')[0]?.slice(0, 120) || undefined;
    return { available: true, command: cmd, ...(version ? { version } : {}) };
  } catch {
    return { available: false, command: cmd };
  }
}

function mapClaudePermissionMode(mode: DesktopCodingPermissionMode): string {
  if (mode === 'plan') return 'plan';
  if (mode === 'auto_edit') return 'acceptEdits';
  return 'default';
}

function summarizeToolInput(toolName: string, input: Record<string, unknown> | undefined): string {
  if (!input) return toolName;
  if (typeof input.command === 'string') return `${toolName}: ${input.command.slice(0, 300)}`;
  if (typeof input.file_path === 'string') return `${toolName}: ${input.file_path.slice(0, 300)}`;
  if (typeof input.path === 'string') return `${toolName}: ${input.path.slice(0, 300)}`;
  return `${toolName}: ${JSON.stringify(input).slice(0, 300)}`;
}

/**
 * Edge-sovereign durable runner for local coding CLI agents (Claude Code / Codex) invoked by
 * Cloud Ada over the Hybrid Companion bridge. Survives transient WS disconnects, journals events
 * to JSONL, isolates work in Git worktrees when enabled, and routes tool permission prompts back
 * to the user's active mobile/web chat.
 */
export class LocalCodingRunner {
  private readonly jobs = new Map<string, ActiveCodingJob>();
  private readonly resolveBinary: NonNullable<LocalCodingRunnerOptions['resolveBinary']>;
  private readonly spawnFn: typeof spawn;
  private readonly jobTimeoutMs: number;
  private cachedProbedAgents?: { ts: number; agents: Array<{ id: DesktopCodingDriver; available: boolean; version?: string }> };

  constructor(private readonly options: LocalCodingRunnerOptions) {
    this.resolveBinary = options.resolveBinary ?? defaultResolveBinary;
    this.spawnFn = options.spawnImpl ?? spawn;
    this.jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  }

  async probeAgents(force = false): Promise<Array<{ id: DesktopCodingDriver; available: boolean; version?: string }>> {
    if (!force && this.cachedProbedAgents && Date.now() - this.cachedProbedAgents.ts < 60_000) {
      return this.cachedProbedAgents.agents;
    }
    const drivers: DesktopCodingDriver[] = ['claude', 'codex'];
    const results = await Promise.all(
      drivers.map(async (id) => {
        const info = await this.resolveBinary(id);
        return { id, available: info.available, ...(info.version ? { version: info.version } : {}) };
      }),
    );
    this.cachedProbedAgents = { ts: Date.now(), agents: results };
    return results;
  }

  async listAvailableAgentNames(): Promise<string[]> {
    const probed = await this.probeAgents();
    return probed.filter((a) => a.available).map((a) => a.id);
  }

  private pushEvent(job: ActiveCodingJob, kind: LocalCodingEvent['kind'], text: string, toolName?: string): void {
    const evt: LocalCodingEvent = {
      seq: job.nextSeq,
      ts: Date.now(),
      kind,
      text: text.slice(0, 2_048),
      ...(toolName ? { toolName: toolName.slice(0, 120) } : {}),
    };
    job.nextSeq += 1;
    job.events.push(evt);
    if (job.events.length > MAX_EVENTS_IN_MEMORY) {
      job.events.splice(0, job.events.length - MAX_EVENTS_IN_MEMORY);
    }
    void appendFile(job.journalPath, `${JSON.stringify(evt)}\n`, 'utf8').catch(() => {});
  }

  private async readGitHead(cwd: string): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd,
        timeout: 4_000,
      });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private async maybeCreateWorktree(
    repoRoot: string,
    jobId: string,
  ): Promise<{ cwd: string; branch?: string } | null> {
    const head = await this.readGitHead(repoRoot);
    if (!head) return null;
    const shortId = jobId.slice(0, 8);
    const branch = `xopc/coding-${shortId}`;
    const worktreeRoot = join(this.options.jobsDir(), 'worktrees', shortId);
    await mkdir(join(this.options.jobsDir(), 'worktrees'), { recursive: true });
    try {
      await execFileAsync('git', ['worktree', 'add', '-b', branch, worktreeRoot, 'HEAD'], {
        cwd: repoRoot,
        timeout: 15_000,
      });
      return { cwd: worktreeRoot, branch };
    } catch {
      return null;
    }
  }

  private async captureGitDiff(cwd: string): Promise<{ diffStat?: string; changedFiles?: string[] }> {
    try {
      const [statusRes, diffRes] = await Promise.all([
        execFileAsync('git', ['status', '--short'], { cwd, timeout: 6_000, maxBuffer: 64 * 1024 }).catch(() => ({ stdout: '' })),
        execFileAsync('git', ['diff', '--stat'], { cwd, timeout: 6_000, maxBuffer: 64 * 1024 }).catch(() => ({ stdout: '' })),
      ]);
      const changedFiles = statusRes.stdout
        .split('\n')
        .map((l) => l.trim().replace(/^[A-Z?]{1,2}\s+/, ''))
        .filter(Boolean)
        .slice(0, 100);
      const diffStat = (diffRes.stdout.trim() || statusRes.stdout.trim()).slice(0, 8_192) || undefined;
      return {
        ...(diffStat ? { diffStat } : {}),
        ...(changedFiles.length > 0 ? { changedFiles } : {}),
      };
    } catch {
      return {};
    }
  }

  private handleClaudeJsonFrame(job: ActiveCodingJob, line: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof frame.type === 'string' ? frame.type : '';

    if (typeof frame.session_id === 'string' && frame.session_id.trim()) {
      job.externalSessionId = frame.session_id.trim().slice(0, 200);
    }

    if (type === 'control_request') {
      const requestId = typeof frame.request_id === 'string' ? frame.request_id : randomUUID();
      const reqObj = frame.request && typeof frame.request === 'object'
        ? (frame.request as Record<string, unknown>)
        : {};
      const toolName = typeof reqObj.tool_name === 'string' ? reqObj.tool_name : 'tool';
      const input = reqObj.input && typeof reqObj.input === 'object'
        ? (reqObj.input as Record<string, unknown>)
        : undefined;
      const summary = summarizeToolInput(toolName, input);
      job.status = 'waiting_permission';
      job.pendingPermission = { requestId, toolName, summary, rawInput: input };
      this.pushEvent(job, 'permission_request', summary, toolName);
      return;
    }

    if (type === 'assistant' && frame.message && typeof frame.message === 'object') {
      const msg = frame.message as { content?: unknown };
      if (Array.isArray(msg.content)) {
        for (const rawBlock of msg.content) {
          if (!rawBlock || typeof rawBlock !== 'object') continue;
          const block = rawBlock as Record<string, unknown>;
          if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            job.summaryChunks.push(block.text.trim());
            this.pushEvent(job, 'text', block.text.trim());
          } else if (block.type === 'tool_use' && typeof block.name === 'string') {
            const input = block.input && typeof block.input === 'object' ? (block.input as Record<string, unknown>) : undefined;
            this.pushEvent(job, 'tool_start', summarizeToolInput(block.name, input), block.name);
          }
        }
      }
      return;
    }

    if (type === 'result') {
      if (typeof frame.result === 'string' && frame.result.trim()) {
        job.summaryChunks.push(frame.result.trim());
        this.pushEvent(job, 'text', frame.result.trim());
      }
      if (frame.is_error === true) {
        job.error = typeof frame.result === 'string' ? frame.result.slice(0, 1_000) : 'Coding agent reported an error';
      }
      // Close stdin once Claude emits the terminal result frame so the CLI exits cleanly instead of idling for input
      if (!job.pendingPermission && job.child?.stdin && !job.child.stdin.destroyed) {
        try {
          job.child.stdin.end();
        } catch {
          /* ignore */
        }
      }
    }
  }

  private handleCodexJsonFrame(job: ActiveCodingJob, line: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(line) as Record<string, unknown>;
    } catch {
      if (line.trim()) this.pushEvent(job, 'text', line.trim());
      return;
    }
    if (typeof frame.thread_id === 'string' && frame.thread_id.trim()) {
      job.externalSessionId = frame.thread_id.trim().slice(0, 200);
    }
    const item = frame.item && typeof frame.item === 'object' ? (frame.item as Record<string, unknown>) : undefined;
    if (item) {
      if (item.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
        job.summaryChunks.push(item.text.trim());
        this.pushEvent(job, 'text', item.text.trim());
      } else if (item.type === 'command_execution' && typeof item.command === 'string') {
        this.pushEvent(job, 'tool_start', `bash: ${item.command.slice(0, 300)}`, 'bash');
      }
    }
  }

  private async handleStart(args: Record<string, unknown>) {
    const mount = await this.options.projectMountStore.getVerifiedMount(String(args.projectId ?? ''));
    if (mount.tier !== 'dev_exec' || mount.allowCodingAgent !== true) {
      return jsonErr(
        'CODING_AGENT_FORBIDDEN',
        `Project "${mount.label}" does not allow local coding agents. Enable dev_exec and "Allow Local Coding Agent" in Desktop Settings.`,
      );
    }

    const activeCount = [...this.jobs.values()].filter(
      (j) => j.status === 'running' || j.status === 'waiting_permission',
    ).length;
    if (activeCount >= MAX_CONCURRENT_JOBS) {
      return jsonErr('CODING_AGENT_BUSY', `Maximum ${MAX_CONCURRENT_JOBS} concurrent local coding jobs already running.`);
    }

    const driver = desktopCodingDriverSchema.parse(args.driver);
    const prompt = String(args.prompt ?? '').trim();
    if (!prompt) return jsonErr('CODING_INVALID_PROMPT');

    const permissionMode = args.permissionMode
      ? desktopCodingPermissionModeSchema.parse(args.permissionMode)
      : 'auto_edit';
    const resumeSessionId = typeof args.resumeSessionId === 'string' && args.resumeSessionId.trim()
      ? args.resumeSessionId.trim()
      : undefined;
    const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined;
    const isolateWorktree = typeof args.isolateWorktree === 'boolean'
      ? args.isolateWorktree
      : mount.isolateWorktree ?? true;

    const binInfo = await this.resolveBinary(driver);
    if (!binInfo.available) {
      return jsonErr(
        'CODING_AGENT_NOT_INSTALLED',
        `Local "${driver}" CLI is not installed or not in PATH on this computer.`,
      );
    }

    const jobId = randomUUID();
    await mkdir(this.options.jobsDir(), { recursive: true });
    const journalPath = join(this.options.jobsDir(), `${jobId}.jsonl`);
    const gitBaselineSha = await this.readGitHead(mount.path);

    let cwd = mount.path;
    let worktreeBranch: string | undefined;
    if (isolateWorktree && !resumeSessionId) {
      const wt = await this.maybeCreateWorktree(mount.path, jobId);
      if (wt) {
        cwd = wt.cwd;
        worktreeBranch = wt.branch;
      }
    }

    const startedAt = Date.now();
    const job: ActiveCodingJob = {
      jobId,
      projectId: mount.id,
      projectLabel: mount.label,
      repoRoot: mount.path,
      driver,
      status: 'running',
      cwd,
      ...(worktreeBranch ? { worktreeBranch } : {}),
      ...(gitBaselineSha ? { gitBaselineSha } : {}),
      startedAt,
      events: [],
      nextSeq: 0,
      summaryChunks: [],
      journalPath,
    };
    this.jobs.set(jobId, job);
    this.pushEvent(job, 'status', `Started ${driver} in ${mount.label}${worktreeBranch ? ` (worktree ${worktreeBranch})` : ''}`);

    const spawnArgs = driver === 'claude'
      ? [
          '-p',
          '--verbose',
          '--output-format', 'stream-json',
          '--input-format', 'stream-json',
          '--permission-prompt-tool', 'stdio',
          '--permission-mode', mapClaudePermissionMode(permissionMode),
          ...(model ? ['--model', model] : []),
          ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
        ]
      : [
          'exec',
          '--json',
          ...(model ? ['--model', model] : []),
          prompt,
        ];

    const child = this.spawnFn(binInfo.command, spawnArgs, {
      cwd,
      shell: false,
      env: buildCodingChildEnv(cwd),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    job.child = child;

    if (driver === 'claude' && child.stdin) {
      const userFrame = JSON.stringify({
        type: 'user',
        message: { role: 'user', content: prompt },
      });
      child.stdin.write(`${userFrame}\n`);
    }

    let stdoutBuffer = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuffer += chunk.toString('utf8');
      let idx = stdoutBuffer.indexOf('\n');
      while (idx !== -1) {
        const line = stdoutBuffer.slice(0, idx).trim();
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        if (line) {
          if (driver === 'claude') this.handleClaudeJsonFrame(job, line);
          else this.handleCodexJsonFrame(job, line);
        }
        idx = stdoutBuffer.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text) this.pushEvent(job, 'status', text.slice(0, 512));
    });

    const finalize = async (exitCode: number | null) => {
      if (job.finalized) return;
      job.finalized = true;
      if (job.timeoutTimer) {
        clearTimeout(job.timeoutTimer);
        job.timeoutTimer = undefined;
      }
      job.child = undefined;
      job.pendingPermission = undefined;
      if (job.status !== 'cancelled') {
        job.status = exitCode === 0 && !job.error ? 'completed' : 'failed';
        if (job.status === 'failed' && !job.error) {
          job.error = `Local ${driver} exited with code ${exitCode ?? -1}`;
        }
      }
      job.finishedAt = Date.now();
      const diff = await this.captureGitDiff(job.cwd);
      job.gitDiffStat = diff.diffStat;
      job.changedFiles = diff.changedFiles;
      // Prune empty/unmodified isolated worktrees on failed or cancelled jobs so the user's repo stays clean
      if (
        job.worktreeBranch
        && job.cwd !== job.repoRoot
        && (job.status === 'failed' || job.status === 'cancelled')
        && (!diff.changedFiles || diff.changedFiles.length === 0)
      ) {
        await execFileAsync('git', ['worktree', 'remove', '--force', job.cwd], {
          cwd: job.repoRoot,
          timeout: 10_000,
        }).catch(() => {});
        await execFileAsync('git', ['branch', '-D', job.worktreeBranch], {
          cwd: job.repoRoot,
          timeout: 5_000,
        }).catch(() => {});
      }
      // Evict oldest finished jobs to bound in-memory history
      const finishedJobs = [...this.jobs.values()]
        .filter((j) => j.finishedAt !== undefined)
        .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
      while (finishedJobs.length > MAX_RETAINED_FINISHED_JOBS) {
        const oldest = finishedJobs.shift();
        if (oldest) this.jobs.delete(oldest.jobId);
      }
      this.pushEvent(job, 'status', `Finished (${job.status})`);
      this.options.onAudit?.({
        ts: Date.now(),
        toolName: 'desktop.coding.start',
        projectId: mount.id,
        projectLabel: mount.label,
        summary: `${driver}: ${prompt.slice(0, 120)}`,
        ok: job.status === 'completed',
        ...(job.error ? { error: job.error } : {}),
      });
    };

    job.timeoutTimer = setTimeout(() => {
      job.error = `Coding job timed out after ${Math.round(this.jobTimeoutMs / 1000)}s`;
      try {
        child.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }, this.jobTimeoutMs);
    job.timeoutTimer.unref?.();

    child.once('error', (err) => {
      job.error = err.message.slice(0, 1_000);
      void finalize(-1);
    });
    child.once('close', (code) => {
      if (stdoutBuffer.trim()) {
        if (driver === 'claude') this.handleClaudeJsonFrame(job, stdoutBuffer.trim());
        else this.handleCodexJsonFrame(job, stdoutBuffer.trim());
      }
      void finalize(code);
    });

    return jsonOk({
      jobId,
      driver,
      status: job.status,
      projectId: mount.id,
      ...(worktreeBranch ? { worktreeBranch } : {}),
      ...(gitBaselineSha ? { gitBaselineSha } : {}),
      startedAt,
    });
  }

  private handleStatus(args: Record<string, unknown>) {
    const jobId = String(args.jobId ?? '');
    const job = this.jobs.get(jobId);
    if (!job) return jsonErr('CODING_JOB_NOT_FOUND', `Unknown coding job ${jobId}`);
    const sinceSeq = typeof args.sinceSeq === 'number' && args.sinceSeq >= 0 ? Math.trunc(args.sinceSeq) : 0;
    const events = job.events.filter((e) => e.seq >= sinceSeq).slice(0, 100);
    const summary = job.summaryChunks.length > 0
      ? job.summaryChunks.join('\n\n').slice(-16_384)
      : undefined;

    return jsonOk({
      jobId: job.jobId,
      driver: job.driver,
      status: job.status,
      nextSeq: job.nextSeq,
      events,
      ...(job.pendingPermission
        ? {
            pendingPermission: {
              requestId: job.pendingPermission.requestId,
              toolName: job.pendingPermission.toolName,
              summary: job.pendingPermission.summary,
            },
          }
        : {}),
      ...(job.externalSessionId ? { externalSessionId: job.externalSessionId } : {}),
      ...(job.worktreeBranch ? { worktreeBranch: job.worktreeBranch } : {}),
      ...(summary ? { summary } : {}),
      ...(job.gitDiffStat ? { gitDiffStat: job.gitDiffStat } : {}),
      ...(job.changedFiles ? { changedFiles: job.changedFiles } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
    });
  }

  private handleControl(args: Record<string, unknown>) {
    const jobId = String(args.jobId ?? '');
    const action = String(args.action ?? '');
    const job = this.jobs.get(jobId);
    if (!job) return jsonErr('CODING_JOB_NOT_FOUND', `Unknown coding job ${jobId}`);

    if (action === 'cancel') {
      job.status = 'cancelled';
      job.pendingPermission = undefined;
      if (job.child) {
        try {
          job.child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
      }
      this.pushEvent(job, 'status', 'Cancelled by user');
      return jsonOk({ jobId, status: job.status, applied: true });
    }

    if (action === 'approve_permission' || action === 'deny_permission') {
      const pending = job.pendingPermission;
      const reqId = typeof args.requestId === 'string' && args.requestId.trim()
        ? args.requestId.trim()
        : pending?.requestId;
      if (!pending || !reqId || pending.requestId !== reqId) {
        return jsonOk({ jobId, status: job.status, applied: false });
      }
      const allow = action === 'approve_permission';
      if (job.driver === 'claude' && job.child?.stdin && !job.child.stdin.destroyed) {
        const responseFrame = JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: pending.requestId,
            response: allow
              ? { behavior: 'allow', updatedInput: pending.rawInput ?? {} }
              : { behavior: 'deny', message: 'Denied remotely by user' },
          },
        });
        job.child.stdin.write(`${responseFrame}\n`);
      }
      job.pendingPermission = undefined;
      job.status = 'running';
      this.pushEvent(job, 'status', allow ? `Approved ${pending.toolName}` : `Denied ${pending.toolName}`);
      return jsonOk({ jobId, status: job.status, applied: true });
    }

    return jsonErr('CODING_INVALID_ACTION');
  }

  definitions(): EndpointToolDefinition[] {
    const byName = new Map(desktopCodingDescriptors().map((d) => [d.name, d]));
    const wrap = (
      name: string,
      handler: (args: Record<string, unknown>) => Promise<ReturnType<typeof jsonOk | typeof jsonErr>> | ReturnType<typeof jsonOk | typeof jsonErr>,
    ): EndpointToolDefinition => {
      const descriptor = byName.get(name);
      if (!descriptor) throw new Error(`Missing coding descriptor: ${name}`);
      return {
        descriptor,
        execute: async (args) => {
          try {
            return await handler(args);
          } catch (err) {
            const code = err instanceof Error ? err.message : 'CODING_OPERATION_FAILED';
            if (/^(?:PROJECT|CODING)_[A-Z_]+$/.test(code)) return jsonErr(code);
            return jsonErr('CODING_OPERATION_FAILED', code);
          }
        },
      };
    };

    return [
      wrap('desktop.coding.probe', async () => jsonOk({ agents: await this.probeAgents() })),
      wrap('desktop.coding.start', (args) => this.handleStart(args)),
      wrap('desktop.coding.status', (args) => this.handleStatus(args)),
      wrap('desktop.coding.control', (args) => this.handleControl(args)),
    ];
  }

  dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.timeoutTimer) clearTimeout(job.timeoutTimer);
      try {
        job.child?.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    this.jobs.clear();
  }
}
