import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, realpath } from 'node:fs/promises';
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

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import type { ProjectAuditEntry, ProjectMountStore } from '../files/project-mount-store.js';
import { applyLoginShellPath, resolveLoginShellPath } from '../infra/login-shell-path.js';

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
  driverRequestId: string;
  requestId: string;
  toolName: string;
  summary: string;
  argsHash: string;
  expiresAt: number;
  rawInput?: Record<string, unknown>;
}

export interface LocalCodingCancelReceipt {
  confirmed: boolean;
  requestedAt: number;
  confirmedAt?: number;
  signal?: string;
  exitCode?: number | null;
}

interface PersistedCodingJobState {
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
  nextSeq: number;
  summaryChunks: string[];
  gitDiffStat?: string;
  changedFiles?: string[];
  error?: string;
  cancelReceipt?: LocalCodingCancelReceipt;
}

interface ActiveCodingJob extends PersistedCodingJobState {
  events: LocalCodingEvent[];
  pendingPermission?: LocalCodingPendingPermission;
  child?: ChildProcess;
  exitPromise?: Promise<number | null>;
  timeoutTimer?: ReturnType<typeof setTimeout>;
  writes?: Promise<void>;
  finalized?: boolean;
  journalPath: string;
  statePath: string;
  waiters: Set<() => void>;
}

export interface LocalCodingRunnerOptions {
  verifyRemoteApprovalSignature?: (input: {
    approvalId: string; argsHash: string; approvedAt: number; signature: string;
  }) => boolean;
  projectMountStore: ProjectMountStore;
  jobsDir: () => string;
  onAudit?: (entry: ProjectAuditEntry) => void;
  /** Optional custom spawner / binary resolver for unit tests. */
  resolveBinary?: (driver: DesktopCodingDriver) => Promise<{ available: boolean; command: string; version?: string }>;
  spawnImpl?: typeof spawn;
  jobTimeoutMs?: number;
  /** Milliseconds to wait for process termination confirmation on cancel (default 3000ms). */
  cancelReceiptWaitMs?: number;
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

function buildCodingChildEnv(cwd: string, loginPath?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    // Strip xopc internal gateway/cloud tokens while preserving user's local CLI auth (HOME/PATH/etc.)
    if (XOPC_INTERNAL_ENV_RE.test(key)) continue;
    env[key] = val;
  }
  env.PWD = cwd;
  return applyLoginShellPath(env, loginPath);
}

async function defaultResolveBinary(
  driver: DesktopCodingDriver,
): Promise<{ available: boolean; command: string; version?: string }> {
  const cmd = driver === 'claude' ? 'claude' : 'codex';
  const loginPath = await resolveLoginShellPath().catch(() => undefined);
  try {
    const { stdout } = await execFileAsync(cmd, ['--version'], {
      timeout: 5_000,
      maxBuffer: 16 * 1024,
      env: applyLoginShellPath({ ...process.env }, loginPath),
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
  private readonly cancelReceiptWaitMs: number;
  private hydration?: Promise<void>;
  private mutations = Promise.resolve();
  private generation = 0;

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.mutations.then(work);
    this.mutations = next.then(() => {}, () => {});
    return next;
  }
  private cachedProbedAgents?: { ts: number; agents: Array<{ id: DesktopCodingDriver; available: boolean; version?: string }> };

  constructor(private readonly options: LocalCodingRunnerOptions) {
    this.resolveBinary = options.resolveBinary ?? defaultResolveBinary;
    this.spawnFn = options.spawnImpl ?? spawn;
    this.jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    this.cancelReceiptWaitMs = options.cancelReceiptWaitMs ?? 3_000;
  }

  private ensureHydrated(): Promise<void> {
    return this.hydration ??= this.hydrate();
  }

  private async hydrate(): Promise<void> {
    const dir = this.options.jobsDir();
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const file of entries) {
      if (!file.endsWith('.state.json')) continue;
      const statePath = join(dir, file);
      try {
        const raw = JSON.parse(await readFile(statePath, 'utf8')) as PersistedCodingJobState;
        if (!raw || typeof raw.jobId !== 'string' || this.jobs.has(raw.jobId)) continue;
        const journalPath = join(dir, `${raw.jobId}.jsonl`);
        const events: LocalCodingEvent[] = [];
        try {
          const lines = (await readFile(journalPath, 'utf8')).split('\n').filter(Boolean);
          for (const line of lines.slice(-MAX_EVENTS_IN_MEMORY)) {
            const parsed = JSON.parse(line) as LocalCodingEvent;
            if (typeof parsed.seq === 'number' && typeof parsed.text === 'string') {
              events.push(parsed);
            }
          }
        } catch {
          /* journal optional */
        }
        const wasInFlight = raw.status === 'running' || raw.status === 'waiting_permission' || raw.status === 'cancelling';
        const status: DesktopCodingJobStatus = wasInFlight ? 'unknown' : raw.status;
        const error = wasInFlight
          ? (raw.error ?? 'Desktop restarted while coding job was in progress; inspect worktree before continuing.')
          : raw.error;
        this.jobs.set(raw.jobId, {
          ...raw,
          nextSeq: Math.max(raw.nextSeq, (events.at(-1)?.seq ?? -1) + 1),
          status,
          ...(error ? { error } : {}),
          events,
          journalPath,
          statePath,
          finalized: !wasInFlight,
          waiters: new Set(),
        });
      } catch {
        /* ignore corrupted state files */
      }
    }
  }

  private persistJobState(job: ActiveCodingJob): void {
    const snapshot: PersistedCodingJobState = {
      jobId: job.jobId,
      projectId: job.projectId,
      projectLabel: job.projectLabel,
      repoRoot: job.repoRoot,
      driver: job.driver,
      status: job.status,
      cwd: job.cwd,
      ...(job.worktreeBranch ? { worktreeBranch: job.worktreeBranch } : {}),
      ...(job.gitBaselineSha ? { gitBaselineSha: job.gitBaselineSha } : {}),
      startedAt: job.startedAt,
      ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
      ...(job.externalSessionId ? { externalSessionId: job.externalSessionId } : {}),
      nextSeq: job.nextSeq,
      summaryChunks: job.summaryChunks.slice(-20),
      ...(job.gitDiffStat ? { gitDiffStat: job.gitDiffStat } : {}),
      ...(job.changedFiles ? { changedFiles: job.changedFiles } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(job.cancelReceipt ? { cancelReceipt: job.cancelReceipt } : {}),
    };
    const data = JSON.stringify(snapshot);
    job.writes = (job.writes ?? Promise.resolve()).then(() => writeTextAtomic(job.statePath, data, { mode: 0o600 }));
    void job.writes.catch(() => { job.error = 'CODING_STATE_WRITE_FAILED'; });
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

  private wakeWaiters(job: ActiveCodingJob): void {
    if (job.waiters.size === 0) return;
    const list = [...job.waiters];
    job.waiters.clear();
    for (const wake of list) wake();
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
    job.writes = (job.writes ?? Promise.resolve()).then(() =>
      appendFile(job.journalPath, JSON.stringify(evt) + '\n', { mode: 0o600 }));
    void job.writes.catch(() => { job.error = 'CODING_JOURNAL_WRITE_FAILED'; });
    this.wakeWaiters(job);
  }

  private async execGit(
    cwd: string,
    args: string[],
    options?: { timeout?: number; maxBuffer?: number },
  ): Promise<{ stdout: string; stderr: string }> {
    const loginPath = await resolveLoginShellPath().catch(() => undefined);
    return execFileAsync('git', args, {
      cwd,
      timeout: options?.timeout ?? 8_000,
      ...(options?.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
      env: applyLoginShellPath({ ...process.env }, loginPath),
    });
  }

  private async readGitHead(cwd: string): Promise<string | undefined> {
    try {
      const { stdout } = await this.execGit(cwd, ['rev-parse', 'HEAD'], { timeout: 4_000 });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  private async createIsolatedWorktree(
    repoRoot: string,
    jobId: string,
    head?: string,
  ): Promise<{ ok: true; cwd: string; branch: string } | { ok: false; reason: string }> {
    if (!head) {
      return { ok: false, reason: 'Repository does not have a valid Git HEAD commit for worktree isolation.' };
    }
    const shortId = jobId.slice(0, 8);
    const branch = `xopc/coding-${shortId}`;
    const worktreeRoot = join(this.options.jobsDir(), 'worktrees', shortId);
    await mkdir(join(this.options.jobsDir(), 'worktrees'), { recursive: true });
    try {
      await this.execGit(repoRoot, ['worktree', 'add', '-b', branch, worktreeRoot, head], {
        timeout: 15_000,
      });
      return { ok: true, cwd: worktreeRoot, branch };
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async captureGitDiff(cwd: string, baseline?: string): Promise<{ diffStat?: string; changedFiles?: string[] }> {
    try {
      const [statusRes, diffRes, names] = await Promise.all([
        this.execGit(cwd, ['status', '--short'], { timeout: 6_000, maxBuffer: 64 * 1024 }).catch(() => ({ stdout: '' })),
        this.execGit(cwd, ['diff', '--stat', baseline ?? 'HEAD'], { timeout: 6_000, maxBuffer: 64 * 1024 }).catch(() => ({ stdout: '' })),
        this.execGit(cwd, ['diff', '--name-only', baseline ?? 'HEAD'], { timeout: 6_000, maxBuffer: 64 * 1024 }).catch(() => ({ stdout: '' })),
      ]);
      const changedFiles = [...new Set([
        ...statusRes.stdout.split('\n').map(l => l.slice(3)),
        ...names.stdout.split('\n'),
      ].filter(Boolean))].slice(0, 100);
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

    if (type === 'control_request' && job.status === 'running') {
      if (typeof frame.request_id !== 'string' || !frame.request_id) return;
      const driverRequestId = frame.request_id;
      const requestId = randomUUID();
      const reqObj = frame.request && typeof frame.request === 'object'
        ? (frame.request as Record<string, unknown>)
        : {};
      const toolName = typeof reqObj.tool_name === 'string' ? reqObj.tool_name : 'tool';
      const input = reqObj.input && typeof reqObj.input === 'object'
        ? (reqObj.input as Record<string, unknown>)
        : undefined;
      const summary = summarizeToolInput(toolName, input);
      job.status = 'waiting_permission';
      const expiresAt = Date.now() + 300_000;
      const argsHash = createHash('sha256').update(JSON.stringify([
        'coding_agent_tool', job.jobId, job.projectId, requestId, toolName, input, expiresAt, randomUUID(),
      ])).digest('hex');
      job.pendingPermission = { driverRequestId, requestId, argsHash, expiresAt, toolName, summary, rawInput: input };
      this.pushEvent(job, 'permission_request', summary, toolName);
      this.persistJobState(job);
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
    const type = typeof frame.type === 'string' ? frame.type : '';
    if (type === 'turn.failed' || type === 'error') {
      const errObj = frame.error && typeof frame.error === 'object' ? (frame.error as { message?: unknown }) : undefined;
      const msg = typeof errObj?.message === 'string'
        ? errObj.message
        : typeof frame.message === 'string'
          ? frame.message
          : 'Codex reported an error';
      job.error = msg.slice(0, 1_000);
      this.pushEvent(job, 'error', job.error);
      return;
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

  private async validWorktree(job: ActiveCodingJob): Promise<boolean> {
    if (!job.worktreeBranch || job.cwd === job.repoRoot) return false;
    try {
      const [root, cwd, branch, common, original] = await Promise.all([
        realpath(job.repoRoot), realpath(job.cwd), this.execGit(job.cwd, ['branch', '--show-current']),
        this.execGit(job.cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
        this.execGit(job.repoRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
      ]);
      return root !== cwd && cwd === await realpath(join(this.options.jobsDir(), 'worktrees', job.worktreeBranch.slice(-8)))
        && branch.stdout.trim() === job.worktreeBranch && common.stdout.trim() === original.stdout.trim();
    } catch {
      return false;
    }
  }

  private async handleStart(args: Record<string, unknown>, generation: number) {
    await this.ensureHydrated();
    if (generation !== this.generation) return jsonErr('CODING_START_INTERRUPTED');
    const mount = await this.options.projectMountStore.getVerifiedMount(String(args.projectId ?? ''));
    if (mount.tier !== 'dev_exec' || mount.allowCodingAgent !== true) {
      return jsonErr(
        'CODING_AGENT_FORBIDDEN',
        `Project "${mount.label}" does not allow local coding agents. Enable dev_exec and "Allow Local Coding Agent" in Desktop Settings.`,
      );
    }

    const activeCount = [...this.jobs.values()].filter(
      (j) => j.status === 'running' || j.status === 'waiting_permission' || j.status === 'cancelling',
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
    const isolateWorktree = mount.isolateWorktree !== false || args.isolateWorktree === true;
    const previous = resumeSessionId ? [...this.jobs.values()]
      .filter(j => j.externalSessionId === resumeSessionId)
      .sort((a, b) => b.startedAt - a.startedAt)[0] : undefined;
    if (resumeSessionId && (!previous || previous.projectId !== mount.id || previous.driver !== driver
      || previous.repoRoot !== mount.path || !previous.finishedAt || previous.status === 'unknown'
      || (isolateWorktree && !previous.worktreeBranch)
      || (previous.worktreeBranch && !await this.validWorktree(previous)))) {
      return jsonErr('WORKTREE_ISOLATION_FAILED', 'Cannot verify the original session and checkout.');
    }

    const binInfo = await this.resolveBinary(driver);
    if (!binInfo.available) {
      return jsonErr(
        'CODING_AGENT_NOT_INSTALLED',
        `Local "${driver}" CLI is not installed or not in PATH on this computer.`,
      );
    }

    const jobId = String(args.jobId ?? randomUUID());
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId) || this.jobs.has(jobId)) {
      return jsonErr('CODING_JOB_ID_INVALID_OR_USED');
    }
    await mkdir(this.options.jobsDir(), { recursive: true });
    const journalPath = join(this.options.jobsDir(), `${jobId}.jsonl`);
    const statePath = join(this.options.jobsDir(), `${jobId}.state.json`);
    const gitBaselineSha = previous?.gitBaselineSha ?? await this.readGitHead(mount.path);

    // Safety Invariant #2: Worktree isolation MUST fail closed and never silently fall back to main tree.
    let cwd = previous?.cwd ?? mount.path;
    let worktreeBranch = previous?.worktreeBranch;
    if (previous && [...this.jobs.values()].some(j => j.cwd === cwd && !j.finishedAt)) {
      return jsonErr('CODING_AGENT_BUSY');
    }
    if (isolateWorktree && !resumeSessionId) {
      const wt = await this.createIsolatedWorktree(mount.path, jobId, gitBaselineSha);
      if (!wt.ok) {
        return jsonErr(
          'WORKTREE_ISOLATION_FAILED',
          `Refusing to modify main workspace "${mount.label}" because isolated worktree creation failed: ${wt.reason}`,
        );
      }
      cwd = wt.cwd;
      worktreeBranch = wt.branch;
    }

    const startedAt = Date.now();
    const job: ActiveCodingJob = {
      jobId,
      externalSessionId: resumeSessionId,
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
      statePath,
      waiters: new Set(),
    };
    this.jobs.set(jobId, job);
    this.pushEvent(job, 'status', `Started ${driver} in ${mount.label}${worktreeBranch ? ` (worktree ${worktreeBranch})` : ''}`);
    this.persistJobState(job);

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
          'exec', '--json', '--sandbox', permissionMode === 'plan' ? 'read-only' : 'workspace-write',
          ...(model ? ['--model', model] : []),
          ...(resumeSessionId ? ['resume', resumeSessionId] : []),
          '--', prompt,
        ];

    const loginPath = await resolveLoginShellPath().catch(() => undefined);
    let child: ChildProcess;
    try {
      await job.writes;
      const current = await this.options.projectMountStore.getVerifiedMount(mount.id);
      if (current.path !== mount.path || current.tier !== 'dev_exec' || !current.allowCodingAgent
        || (current.isolateWorktree !== false && !worktreeBranch)) throw new Error('CODING_AGENT_FORBIDDEN');
      if (generation !== this.generation || job.status !== 'running' || job.cancelReceipt || this.jobs.get(jobId) !== job) {
        throw new Error('CODING_START_INTERRUPTED');
      }
      child = this.spawnFn(binInfo.command, spawnArgs, {
        cwd,
        shell: false,
        env: buildCodingChildEnv(cwd, loginPath),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      job.status = 'failed';
      job.finishedAt = Date.now();
      job.error = err instanceof Error ? err.message : String(err);
      this.pushEvent(job, 'error', job.error);
      this.persistJobState(job);
      return jsonErr('CODING_START_FAILED', job.error);
    }
    job.child = child;
    child.stdin?.on('error', (error) => { job.error = error.message.slice(0, 1000); });
    if (driver === 'codex') child.stdin?.end();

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
      if (job.status === 'cancelling') {
        job.status = 'cancelled';
        const now = Date.now();
        job.cancelReceipt = {
          confirmed: true,
          requestedAt: job.cancelReceipt?.requestedAt ?? now,
          confirmedAt: now,
          signal: job.cancelReceipt?.signal ?? 'SIGTERM',
          exitCode,
        };
      } else {
        const diff = await this.captureGitDiff(job.cwd, job.gitBaselineSha);
        job.gitDiffStat = diff.diffStat;
        job.changedFiles = diff.changedFiles;
        job.status = exitCode === 0 && !job.error ? 'completed' : 'failed';
        if (job.status === 'failed' && !job.error) {
          job.error = `Local ${driver} exited with code ${exitCode ?? -1}`;
        }
      }
      job.finishedAt = Date.now();
      // Keep failed worktrees until explicit delivery. A clean status can still contain new commits.
      // Evict oldest finished jobs to bound in-memory history
      const finishedJobs = [...this.jobs.values()]
        .filter(j => j.finishedAt !== undefined && (!j.worktreeBranch || j.cwd === j.repoRoot))
        .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
      while (finishedJobs.length > MAX_RETAINED_FINISHED_JOBS) {
        const oldest = finishedJobs.shift();
        if (oldest) this.jobs.delete(oldest.jobId);
      }
      this.pushEvent(job, 'status', `Finished (${job.status})`);
      this.persistJobState(job);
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

    job.exitPromise = new Promise<number | null>((resolve) => {
      child.once('error', (err) => {
        job.error = err.message.slice(0, 1_000);
        // A failed kill emits error too. Only close confirms termination.
        this.pushEvent(job, 'error', job.error);
      });
      child.once('close', (code) => {
        if (stdoutBuffer.trim()) {
          if (driver === 'claude') this.handleClaudeJsonFrame(job, stdoutBuffer.trim());
          else this.handleCodexJsonFrame(job, stdoutBuffer.trim());
        }
        void finalize(code).catch(() => { job.error = 'CODING_FINALIZE_FAILED'; }).finally(() => resolve(code));
      });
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

  private async handleStatus(args: Record<string, unknown>, signal?: AbortSignal) {
    await this.ensureHydrated();
    const jobId = String(args.jobId ?? '');
    const job = this.jobs.get(jobId);
    if (!job) return jsonErr('CODING_JOB_NOT_FOUND', `Unknown coding job ${jobId}`);
    const sinceSeq = typeof args.sinceSeq === 'number' && args.sinceSeq >= 0 ? Math.trunc(args.sinceSeq) : 0;
    const waitMs = typeof args.waitMs === 'number' && Number.isFinite(args.waitMs)
      ? Math.min(15_000, Math.max(0, Math.trunc(args.waitMs)))
      : 0;

    if (
      waitMs > 0
      && job.status === 'running'
      && !job.pendingPermission
      && !job.events.some((e) => e.seq >= sinceSeq)
      && !signal?.aborted
    ) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          job.waiters.delete(finish);
          signal?.removeEventListener('abort', finish);
          resolve();
        };
        job.waiters.add(finish);
        const timer = setTimeout(finish, waitMs);
        timer.unref?.();
        signal?.addEventListener('abort', finish, { once: true });
      });
    }

    let source = job.events;
    if (sinceSeq < (job.events[0]?.seq ?? job.nextSeq)) {
      await job.writes;
      source = (await readFile(job.journalPath, 'utf8')).split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as LocalCodingEvent);
    }
    const events = source.filter(e => e.seq >= sinceSeq).slice(0, 100);
    if (events.some((e, i) => e.seq !== sinceSeq + i) || (!events.length && sinceSeq < job.nextSeq)) {
      return jsonErr('CODING_EVENT_GAP');
    }
    const cursor = sinceSeq + events.length;
    const summary = job.summaryChunks.length > 0
      ? job.summaryChunks.join('\n\n').slice(-16_384)
      : undefined;

    return jsonOk({
      jobId: job.jobId,
      driver: job.driver,
      status: job.status,
      nextSeq: cursor,
      latestSeq: job.nextSeq,
      hasMore: cursor < job.nextSeq,
      events,
      ...(job.pendingPermission
        ? {
            pendingPermission: {
              requestId: job.pendingPermission.requestId,
              argsHash: job.pendingPermission.argsHash,
              expiresAt: job.pendingPermission.expiresAt,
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
      ...(job.cancelReceipt ? { cancelReceipt: job.cancelReceipt } : {}),
    });
  }

  private async handleList(args: Record<string, unknown>) {
    await this.ensureHydrated();
    const activeOnly = args.activeOnly === true;
    const jobs = [...this.jobs.values()]
      .filter((j) => !activeOnly || (j.status === 'running' || j.status === 'waiting_permission' || j.status === 'cancelling' || j.status === 'unknown'))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 50)
      .map((j) => ({
        jobId: j.jobId,
        projectId: j.projectId,
        projectLabel: j.projectLabel,
        driver: j.driver,
        status: j.status,
        nextSeq: j.nextSeq,
        ...(j.worktreeBranch ? { worktreeBranch: j.worktreeBranch } : {}),
        startedAt: j.startedAt,
        ...(j.finishedAt !== undefined ? { finishedAt: j.finishedAt } : {}),
        ...(j.error ? { error: j.error } : {}),
      }));
    return jsonOk({ jobs });
  }

  private async handleDiff(args: Record<string, unknown>) {
    await this.ensureHydrated();
    const jobId = String(args.jobId ?? '');
    const job = this.jobs.get(jobId);
    if (!job) return jsonErr('CODING_JOB_NOT_FOUND', `Unknown coding job ${jobId}`);

    const mount = await this.options.projectMountStore.getVerifiedMount(job.projectId);
    if (!mount.allowCodingAgent || mount.tier !== 'dev_exec' || mount.path !== job.repoRoot) {
      return jsonErr('CODING_AGENT_FORBIDDEN');
    }
    if (job.worktreeBranch && !await this.validWorktree(job)) return jsonErr('WORKTREE_ISOLATION_FAILED');

    try {
      const [summary, patch] = await Promise.all([
        this.captureGitDiff(job.cwd, job.gitBaselineSha),
        this.execGit(job.cwd, ['diff', job.gitBaselineSha ?? 'HEAD'], { maxBuffer: 256 * 1024 }),
      ]);
      const truncated = patch.stdout.length > 60_000;
      return jsonOk({
        jobId,
        ...(job.worktreeBranch ? { worktreeBranch: job.worktreeBranch } : {}),
        ...(summary.diffStat ? { gitDiffStat: summary.diffStat } : {}),
        ...(summary.changedFiles ? { changedFiles: summary.changedFiles } : {}),
        diff: truncated ? patch.stdout.slice(0, 60_000) + '\n... (diff truncated)' : patch.stdout,
        truncated,
      });
    } catch (err) {
      return jsonErr('CODING_DIFF_FAILED', err instanceof Error ? err.message : String(err));
    }
  }

  private async handleFinalize(args: Record<string, unknown>) {
    await this.ensureHydrated();
    const jobId = String(args.jobId ?? '');
    const action = String(args.action ?? '');
    const job = this.jobs.get(jobId);
    if (!job) return jsonErr('CODING_JOB_NOT_FOUND', `Unknown coding job ${jobId}`);
    if (job.status === 'unknown' || job.status === 'running' || job.status === 'waiting_permission' || job.status === 'cancelling') {
      return jsonErr('CODING_JOB_STILL_ACTIVE', 'Wait for or cancel the coding job before finalizing its worktree.');
    }
    if (action === 'merge_to_current' && job.status !== 'completed') return jsonErr('CODING_JOB_NOT_SUCCESSFUL');
    if (!job.worktreeBranch || job.cwd === job.repoRoot) {
      return jsonOk({
        jobId: job.jobId,
        action,
        applied: false,
        message: 'This coding job ran directly in the main workspace without an isolated worktree.',
      });
    }

    const mount = await this.options.projectMountStore.getVerifiedMount(job.projectId);
    if (!mount.allowCodingAgent || mount.tier !== 'dev_exec' || mount.path !== job.repoRoot
      || !await this.validWorktree(job)
      || [...this.jobs.values()].some(j => j !== job && j.cwd === job.cwd && (!j.finishedAt || j.startedAt >= job.startedAt))) {
      return jsonErr('WORKTREE_ISOLATION_FAILED');
    }
    const branch = job.worktreeBranch;
    const approvedAt = Number(args.approvedAt);
    const now = Date.now();
    const argsHash = createHash('sha256').update(JSON.stringify(['worktree', jobId, job.projectId, branch, action])).digest('hex');
    if (!Number.isSafeInteger(approvedAt) || approvedAt > now + 5_000 || now - approvedAt > 60_000
      || !this.options.verifyRemoteApprovalSignature?.({
        approvalId: jobId, approvedAt, argsHash, signature: String(args.signature ?? ''),
      })) return jsonErr('CODING_APPROVAL_INVALID');
    if (action === 'discard') {
      await this.execGit(job.repoRoot, ['worktree', 'remove', '--force', job.cwd], { timeout: 10_000 });
      await this.execGit(job.repoRoot, ['branch', '-D', branch], { timeout: 5_000 });
      job.cwd = job.repoRoot;
      this.persistJobState(job);
      return jsonOk({ jobId: job.jobId, action, applied: true, branch, message: `Removed worktree and deleted branch ${branch}.` });
    }

    if (action !== 'keep_branch' && action !== 'merge_to_current') return jsonErr('CODING_INVALID_ACTION');
    if (action === 'merge_to_current') {
      const mainStatus = await this.execGit(job.repoRoot, ['status', '--porcelain'], { timeout: 6_000 });
      if (mainStatus.stdout.trim()) {
        return jsonErr(
          'CODING_MAIN_TREE_DIRTY',
          `Main repository "${job.projectLabel}" has uncommitted changes. Commit or stash them, or choose keep_branch instead.`,
        );
      }
    }
    const wtStatus = await this.execGit(job.cwd, ['status', '--porcelain'], { timeout: 6_000 });
    if (wtStatus.stdout.trim()) {
      await this.execGit(job.cwd, ['add', '-A'], { timeout: 6_000 });
      await this.execGit(
        job.cwd,
        ['-c', 'commit.gpgsign=false', '-c', 'user.name=xopc', '-c', 'user.email=xopc@local', 'commit', '-m', `xopc: coding job ${job.jobId.slice(0, 8)}`],
        { timeout: 10_000 },
      );
    }

    if (action === 'merge_to_current') {
      try {
        await this.execGit(job.repoRoot, ['-c', 'commit.gpgsign=false', 'merge', '--no-edit', branch], { timeout: 15_000 });
      } catch (mergeErr) {
        await this.execGit(job.repoRoot, ['merge', '--abort'], { timeout: 5_000 }).catch(() => {});
        return jsonErr(
          'CODING_MERGE_CONFLICT',
          `Merging ${branch} into current branch failed (${mergeErr instanceof Error ? mergeErr.message : String(mergeErr)}). Branch ${branch} is preserved.`,
        );
      }
    }

    // Only an explicit discard may force removal if files changed during delivery.
    await this.execGit(job.repoRoot, ['worktree', 'remove', job.cwd], { timeout: 10_000 });
    if (action === 'merge_to_current') {
      await this.execGit(job.repoRoot, ['branch', '-d', branch], { timeout: 5_000 }).catch(() => {});
    }
    job.cwd = job.repoRoot;
    this.persistJobState(job);
    const message = action === 'merge_to_current' ? 'Merged ' + branch + ' into current branch.' : 'Saved changes on ' + branch + '.';
    return jsonOk({ jobId, action, applied: true, branch, message });
  }

  private async handleControl(args: Record<string, unknown>) {
    await this.ensureHydrated();
    const jobId = String(args.jobId ?? '');
    const action = String(args.action ?? '');
    const job = this.jobs.get(jobId);
    if (!job) return jsonErr('CODING_JOB_NOT_FOUND', `Unknown coding job ${jobId}`);

    if (action === 'cancel') {
      const requestedAt = job.cancelReceipt?.requestedAt ?? Date.now();
      if (job.status === 'cancelled' && job.cancelReceipt?.confirmed) {
        return jsonOk({ jobId, status: 'cancelled', applied: true, cancelReceipt: job.cancelReceipt });
      }
      if (job.finalized || job.status === 'completed' || job.status === 'failed' || job.status === 'cancelling') {
        return jsonOk({ jobId, status: job.status, applied: false });
      }
      if (!job.child || job.status === 'unknown') {
        job.status = 'unknown';
        job.cancelReceipt = { confirmed: false, requestedAt };
        this.persistJobState(job);
        return jsonOk({ jobId, status: job.status, applied: false, cancelReceipt: job.cancelReceipt });
      }
      // Safety Invariant #4: Enter `cancelling` first and only confirm `cancelled` once the child exits.
      job.status = 'cancelling';
      job.pendingPermission = undefined;
      job.cancelReceipt = { confirmed: false, requestedAt, signal: 'SIGTERM' };
      this.pushEvent(job, 'status', 'Stop requested; terminating local process...');
      this.persistJobState(job);

      if (job.child) {
        try {
          job.child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
        const escalateTimer = setTimeout(() => {
          if (job.child && !job.finalized) {
            if (job.cancelReceipt) job.cancelReceipt.signal = 'SIGKILL';
            try {
              job.child.kill('SIGKILL');
            } catch {
              /* ignore */
            }
          }
        }, Math.min(2_000, Math.max(25, Math.floor(this.cancelReceiptWaitMs * 0.65))));
        escalateTimer.unref?.();

        if (job.exitPromise) {
          await Promise.race([
            job.exitPromise,
            new Promise<void>((resolve) => {
              const t = setTimeout(resolve, this.cancelReceiptWaitMs);
              t.unref?.();
            }),
          ]);
        }
        if (job.finalized) clearTimeout(escalateTimer);
      }

      return jsonOk({
        jobId,
        status: job.status,
        applied: true,
        ...(job.cancelReceipt ? { cancelReceipt: job.cancelReceipt } : {}),
      });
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
      const approvedAt = Number(args.approvedAt);
      const now = Date.now();
      if (job.status !== 'waiting_permission' || !job.child?.stdin?.writable || now >= pending.expiresAt
        || !Number.isSafeInteger(approvedAt) || approvedAt > now + 5_000 || now - approvedAt > 60_000
        || !this.options.verifyRemoteApprovalSignature?.({
          approvalId: pending.requestId, approvedAt, argsHash: pending.argsHash + '.' + action,
          signature: String(args.signature ?? ''),
        })) return jsonErr('CODING_APPROVAL_INVALID');
      const mount = await this.options.projectMountStore.getVerifiedMount(job.projectId);
      if (mount.path !== job.repoRoot || !mount.allowCodingAgent || mount.tier !== 'dev_exec'
        || job.pendingPermission !== pending || Date.now() >= pending.expiresAt) return jsonErr('CODING_APPROVAL_INVALID');
      if (job.driver === 'claude' && job.child?.stdin && !job.child.stdin.destroyed) {
        const responseFrame = JSON.stringify({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: pending.driverRequestId,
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
      this.persistJobState(job);
      return jsonOk({ jobId, status: job.status, applied: true });
    }

    return jsonErr('CODING_INVALID_ACTION');
  }

  definitions(): EndpointToolDefinition[] {
    const byName = new Map(desktopCodingDescriptors().map((d) => [d.name, d]));
    const wrap = (
      name: string,
      handler: (args: Record<string, unknown>, signal?: AbortSignal) => Promise<ReturnType<typeof jsonOk | typeof jsonErr>> | ReturnType<typeof jsonOk | typeof jsonErr>,
    ): EndpointToolDefinition => {
      const descriptor = byName.get(name);
      if (!descriptor) throw new Error(`Missing coding descriptor: ${name}`);
      return {
        descriptor,
        execute: async (args, context) => {
          try {
            return await handler(args, context?.signal);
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
      wrap('desktop.coding.start', (args) => {
        const generation = this.generation;
        return this.serialize(() => this.handleStart(args, generation));
      }),
      wrap('desktop.coding.status', (args, signal) => this.handleStatus(args, signal)),
      wrap('desktop.coding.control', (args) => this.handleControl(args)),
      wrap('desktop.coding.diff', (args) => this.handleDiff(args)),
      wrap('desktop.coding.finalize', (args) => this.serialize(() => this.handleFinalize(args))),
      wrap('desktop.coding.list', (args) => this.handleList(args)),
    ];
  }

  async cancelAll(): Promise<void> {
    // Invalidate starts queued before the kill switch, including starts awaiting binary discovery.
    this.generation++;
    const active = [...this.jobs.values()].filter(job => job.child && !job.finalized);
    await Promise.all(active.map(job => this.handleControl({ jobId: job.jobId, action: 'cancel' })));
  }

  dispose(): void {
    this.generation++;
    for (const job of this.jobs.values()) {
      if (job.timeoutTimer) clearTimeout(job.timeoutTimer);
      this.wakeWaiters(job);
      try {
        job.child?.kill('SIGTERM');
      } catch {
        /* ignore */
      }
    }
    this.jobs.clear();
  }
}
