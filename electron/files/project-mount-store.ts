import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, opendir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { EndpointToolDefinition } from '@xopcai/endpoint-tools-client';
import {
  DESKTOP_PROJECT_MAX_OUTPUT_BYTES,
  DESKTOP_PROJECT_MAX_TEXT_BYTES,
  desktopProjectDescriptors,
  desktopProjectPermissionTierSchema,
  type DesktopProjectMountSummary,
  type DesktopProjectPermissionTier,
} from '@xopcai/endpoint-tools-protocol';
import { z } from 'zod';

import { writeTextAtomic } from '../../src/infra/write-file-atomic.js';
import { applyLoginShellPath, resolveLoginShellPath } from '../infra/login-shell-path.js';

const execFileAsync = promisify(execFile);

const MAX_MOUNTED_PROJECTS = 20;
const MAX_LIST_ENTRIES = 200;
const MAX_GREP_MATCHES = 100;
const MAX_GREP_FILES_WALKED = 4_000;

const mountedProjectRecordSchema = z.strictObject({
  id: z.string().uuid(),
  label: z.string().min(1).max(120),
  path: z.string().min(1).max(4096),
  identity: z.string().min(1),
  tier: desktopProjectPermissionTierSchema,
  addedAt: z.number().int().nonnegative(),
  allowCodingAgent: z.boolean().optional(),
  isolateWorktree: z.boolean().optional(),
});

const projectMountStateSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  projects: z.array(mountedProjectRecordSchema).max(MAX_MOUNTED_PROJECTS),
});

export type MountedProjectRecord = z.infer<typeof mountedProjectRecordSchema>;
type ProjectMountState = z.infer<typeof projectMountStateSchema>;

export interface ProjectCommandConfirmationRequest {
  projectId: string;
  projectLabel: string;
  argv: string[];
  cwd: string;
  reason: string;
}

export interface ProjectAuditEntry {
  ts: number;
  toolName: string;
  projectId?: string;
  projectLabel?: string;
  summary: string;
  ok: boolean;
  error?: string;
}

export interface ProjectMountStoreOptions {
  settingsPath: () => string;
  confirmCommand?: (req: ProjectCommandConfirmationRequest, signal: AbortSignal) => Promise<boolean>;
  isDesktopInteractive?: () => boolean;
  /** Cryptographic verifier bound to the active EndpointTurnClaim secret so LLMs cannot forge remoteApproval. */
  verifyRemoteApprovalSignature?: (input: {
    approvalId: string;
    argsHash: string;
    approvedAt: number;
    signature: string;
  }) => boolean;
  onAudit?: (entry: ProjectAuditEntry) => void;
  onChanged?: () => void;
}

const SENSITIVE_BASENAME_PATTERNS: ReadonlyArray<RegExp> = [
  /^\.env(?:\..+)?$/i,
  /^.*\.pem$/i,
  /^.*\.key$/i,
  /^.*\.p12$/i,
  /^.*\.pfx$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\..+)?$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^credentials\.json$/i,
  /^secrets?\.(?:json|ya?ml|toml)$/i,
  /^service[-_]?account.*\.json$/i,
];

const SENSITIVE_SEGMENT_NAMES = new Set(['.git', '.ssh', '.aws', '.gnupg', '.kube']);

const SAFE_AUTO_BINARIES = new Set([
  'vitest',
  'jest',
  'pytest',
  'tsc',
  'eslint',
  'oxlint',
  'prettier',
  'ruff',
  'mypy',
  'gofmt',
]);

const SAFE_PACKAGE_MANAGER_SUBCOMMANDS = new Set([
  'test',
  'lint',
  'typecheck',
  'type-check',
  'check',
  'build',
  'fmt',
  'format',
]);

const SAFE_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'branch',
  'show',
  'rev-parse',
  'ls-files',
]);

const SAFE_CARGO_GO_SUBCOMMANDS = new Set(['test', 'check', 'build', 'vet', 'clippy', 'fmt']);

const ALWAYS_CONFIRM_BINARIES = new Set([
  'rm',
  'rmdir',
  'sudo',
  'su',
  'curl',
  'wget',
  'nc',
  'ncat',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'dd',
  'mkfs',
  'chmod',
  'chown',
  'kill',
  'pkill',
  'osascript',
  'sh',
  'bash',
  'zsh',
  'fish',
  'cmd',
  'powershell',
  'pwsh',
]);

const SENSITIVE_ENV_PATTERN = /(?:SECRET|TOKEN|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE)/i;

function fileIdentity(info: { dev: number; ino: number; birthtimeMs: number }): string {
  return `${info.dev}:${info.ino}:${Math.trunc(info.birthtimeMs)}`;
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function isWithinRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Hardcoded edge-sovereign sensitive file denylist. Cannot be overridden by Cloud Brain.
 */
export function isSensitiveProjectPath(rawRelativePath: string): boolean {
  const normalized = rawRelativePath.replaceAll('\\', '/').replace(/^\/+/, '');
  if (!normalized) return false;
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return false;

  for (const seg of segments) {
    if (SENSITIVE_SEGMENT_NAMES.has(seg.toLowerCase())) return true;
  }

  const leaf = segments[segments.length - 1]!;
  return SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(leaf));
}

const DANGEROUS_GIT_FLAG_RE = /^(?:-c|--config-env(?:=|$)|--exec-path(?:=|$)|--git-dir(?:=|$)|--work-tree(?:=|$)|--ext-diff$|--textconv(?:=|$)|--no-index$|--output(?:=|$)|--upload-pack(?:=|$)|--receive-pack(?:=|$)|-o$)/i;

const SAFE_GIT_BRANCH_READONLY_FLAGS = new Set([
  '-a',
  '--all',
  '-r',
  '--remotes',
  '-v',
  '-vv',
  '--verbose',
  '--show-current',
  '--list',
  '--no-color',
  '--color',
  '--merged',
  '--no-merged',
]);

function isReadOnlyGitBranchArgs(rest: string[]): boolean {
  for (const arg of rest) {
    if (SAFE_GIT_BRANCH_READONLY_FLAGS.has(arg)) continue;
    if (/^--(?:format|sort|color)=/.test(arg)) continue;
    return false;
  }
  return true;
}

const BARE_EXECUTABLE_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/i;

function isBareExecutableName(raw: string): boolean {
  if (!raw || raw === '.' || raw === '..') return false;
  if (raw.includes('/') || raw.includes('\\') || raw.includes(':') || raw.includes('\0')) {
    return false;
  }
  return BARE_EXECUTABLE_NAME_RE.test(raw) && basename(raw) === raw;
}

function isUnsafePathValue(raw: string): boolean {
  if (!raw) return false;
  if (raw.includes('\0')) return true;
  const normalized = raw.replaceAll('\\', '/');
  return (
    normalized === '..'
    || normalized.startsWith('../')
    || normalized.includes('/../')
    || normalized.endsWith('/..')
    || normalized === '~'
    || normalized.startsWith('~/')
    || normalized.startsWith('/')
    || /^[a-zA-Z]:/.test(normalized)
    || isAbsolute(raw)
  );
}

function hasUnsafePathEscapeArg(args: string[]): boolean {
  return args.some((arg) => {
    if (!arg) return false;
    if (arg.includes('\0')) return true;
    if (!arg.startsWith('-')) {
      return isUnsafePathValue(arg);
    }
    // Inspect --flag=value and -f=value payloads
    const eqIndex = arg.indexOf('=');
    if (eqIndex > 0 && isUnsafePathValue(arg.slice(eqIndex + 1))) {
      return true;
    }
    // Inspect attached short-flag path payloads such as -C/tmp or -C../outside
    if (!arg.startsWith('--') && arg.length > 2 && isUnsafePathValue(arg.slice(2))) {
      return true;
    }
    return false;
  });
}

export function classifyCommandSafety(argv: string[]): { autoAllow: boolean; reason: string } {
  const rawExecutable = argv[0] ?? '';
  if (!rawExecutable.trim()) return { autoAllow: false, reason: 'Empty executable name' };
  if (!isBareExecutableName(rawExecutable)) {
    return {
      autoAllow: false,
      reason: 'Executable paths (relative or absolute) always require explicit confirmation.',
    };
  }
  const bin = rawExecutable.toLowerCase();
  const args = argv.slice(1);
  if (ALWAYS_CONFIRM_BINARIES.has(bin)) {
    return { autoAllow: false, reason: `Executable "${bin}" always requires explicit desktop confirmation.` };
  }
  if (hasUnsafePathEscapeArg(args)) {
    return { autoAllow: false, reason: 'Arguments referencing absolute or parent-directory paths require confirmation.' };
  }
  if (SAFE_AUTO_BINARIES.has(bin)) {
    return { autoAllow: true, reason: 'Allowlisted read/test/lint tool' };
  }
  if (bin === 'git') {
    const sub = (argv[1] ?? '').toLowerCase();
    if (!sub || sub.startsWith('-')) {
      return { autoAllow: false, reason: 'Git flags before subcommand require confirmation.' };
    }
    if (args.some((arg) => DANGEROUS_GIT_FLAG_RE.test(arg))) {
      return { autoAllow: false, reason: 'Git command contains flags that can execute code or write outside the repo.' };
    }
    if (SAFE_GIT_SUBCOMMANDS.has(sub)) {
      if (sub === 'branch' && !isReadOnlyGitBranchArgs(argv.slice(2))) {
        return { autoAllow: false, reason: 'Mutating or non-listing git branch arguments require confirmation.' };
      }
      return { autoAllow: true, reason: 'Read-only git subcommand' };
    }
    return { autoAllow: false, reason: `Git subcommand "${sub}" requires confirmation.` };
  }
  if (bin === 'pnpm' || bin === 'npm' || bin === 'yarn' || bin === 'bun') {
    const sub = (argv[1] ?? '').toLowerCase();
    if (!sub || sub.startsWith('-')) {
      return { autoAllow: false, reason: 'Package manager flags before subcommand require confirmation.' };
    }
    const script = sub === 'run' ? (argv[2] ?? '').toLowerCase() : sub;
    if (SAFE_PACKAGE_MANAGER_SUBCOMMANDS.has(script)) {
      return { autoAllow: true, reason: `Safe package script "${script}"` };
    }
    return { autoAllow: false, reason: `Package manager command "${argv.slice(0, 3).join(' ')}" requires confirmation.` };
  }
  if (bin === 'cargo' || bin === 'go' || bin === 'swift') {
    const sub = (argv[1] ?? '').toLowerCase();
    if (!sub || sub.startsWith('-')) {
      return { autoAllow: false, reason: `${bin} flags before subcommand require confirmation.` };
    }
    if (SAFE_CARGO_GO_SUBCOMMANDS.has(sub)) {
      return { autoAllow: true, reason: `Safe ${bin} ${sub}` };
    }
    return { autoAllow: false, reason: `${bin} subcommand "${sub}" requires confirmation.` };
  }
  return { autoAllow: false, reason: `Command "${bin}" is not on the auto-run allowlist.` };
}

function sanitizeAbsolutePathEnv(rawPath: string | undefined): string | undefined {
  if (!rawPath) return rawPath;
  const safeEntries = rawPath
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && isAbsolute(entry));
  return safeEntries.join(delimiter);
}

function buildSanitizedChildEnv(projectRoot: string, loginPath?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (SENSITIVE_ENV_PATTERN.test(k)) continue;
    env[k] = v;
  }
  env.CI = 'true';
  env.PWD = projectRoot;
  const withLoginPath = applyLoginShellPath(env, loginPath);
  if (withLoginPath.PATH) {
    withLoginPath.PATH = sanitizeAbsolutePathEnv(withLoginPath.PATH);
  }
  if (withLoginPath.Path) {
    withLoginPath.Path = sanitizeAbsolutePathEnv(withLoginPath.Path);
  }
  return withLoginPath;
}

function buildSimpleUnifiedDiff(filePath: string, before: string, after: string): string {
  const oldLines = before === '' ? [] : before.split('\n');
  const newLines = after === '' ? [] : after.split('\n');
  const lines: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix
    && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldChangedEnd = oldLines.length - suffix;
  const newChangedEnd = newLines.length - suffix;
  const ctxStart = Math.max(0, prefix - 2);
  const oldCtxEnd = Math.min(oldLines.length, oldChangedEnd + 2);
  const newCtxEnd = Math.min(newLines.length, newChangedEnd + 2);

  lines.push(
    `@@ -${ctxStart + 1},${oldCtxEnd - ctxStart} +${ctxStart + 1},${newCtxEnd - ctxStart} @@`,
  );
  for (let i = ctxStart; i < prefix; i++) lines.push(` ${oldLines[i]}`);
  for (let i = prefix; i < oldChangedEnd; i++) lines.push(`-${oldLines[i]}`);
  for (let i = prefix; i < newChangedEnd; i++) lines.push(`+${newLines[i]}`);
  for (let i = oldChangedEnd; i < oldCtxEnd; i++) lines.push(` ${oldLines[i]}`);

  const full = lines.join('\n');
  if (Buffer.byteLength(full, 'utf8') <= DESKTOP_PROJECT_MAX_OUTPUT_BYTES) return full;
  return full.slice(0, DESKTOP_PROJECT_MAX_OUTPUT_BYTES - 32) + '\n... (diff truncated)';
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

export class ProjectMountStore {
  private updates = Promise.resolve();
  private readonly consumedApprovalIds = new Set<string>();

  constructor(private readonly options: ProjectMountStoreOptions) {}

  private async load(): Promise<ProjectMountState> {
    try {
      const raw = await readFile(this.options.settingsPath(), 'utf8');
      return projectMountStateSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { revision: 0, projects: [] };
      }
      throw err;
    }
  }

  private async save(state: ProjectMountState): Promise<void> {
    await writeTextAtomic(this.options.settingsPath(), JSON.stringify(state, null, 2), {
      mode: 0o600,
      ensureDirMode: 0o700,
    });
    this.options.onChanged?.();
  }

  async listRecords(): Promise<MountedProjectRecord[]> {
    return (await this.load()).projects;
  }

  async addProject(rawPath: string, tier: DesktopProjectPermissionTier = 'read_only'): Promise<MountedProjectRecord> {
    const validTier = desktopProjectPermissionTierSchema.parse(tier);
    const task = this.updates.then(async () => {
      const state = await this.load();
      const canonicalPath = await realpath(rawPath);
      if (canonicalPath === parse(canonicalPath).root || !basename(canonicalPath)) {
        throw new Error('PROJECT_ROOT_NOT_SUPPORTED');
      }
      const info = await lstat(canonicalPath);
      if (!info.isDirectory()) throw new Error('PROJECT_NOT_A_DIRECTORY');
      const existing = state.projects.find((p) => p.path === canonicalPath);
      if (existing) {
        const updated: MountedProjectRecord = { ...existing, tier: validTier, identity: fileIdentity(info) };
        const projects = state.projects.map((p) => (p.id === existing.id ? updated : p));
        await this.save({ revision: state.revision + 1, projects });
        return updated;
      }
      if (state.projects.length >= MAX_MOUNTED_PROJECTS) {
        throw new Error('PROJECT_LIMIT_REACHED');
      }
      const record: MountedProjectRecord = {
        id: randomUUID(),
        label: basename(canonicalPath).slice(0, 120),
        path: canonicalPath,
        identity: fileIdentity(info),
        tier: validTier,
        addedAt: Date.now(),
      };
      await this.save({ revision: state.revision + 1, projects: [...state.projects, record] });
      return record;
    });
    this.updates = task.then(() => undefined, () => undefined);
    return task;
  }

  async updateProjectTier(projectId: string, tier: DesktopProjectPermissionTier): Promise<MountedProjectRecord> {
    const validTier = desktopProjectPermissionTierSchema.parse(tier);
    const task = this.updates.then(async () => {
      const state = await this.load();
      const existing = state.projects.find((p) => p.id === projectId);
      if (!existing) throw new Error('PROJECT_NOT_FOUND');
      const updated: MountedProjectRecord = {
        ...existing,
        tier: validTier,
        // Downgrading below dev_exec automatically disables coding agent execution
        ...(validTier !== 'dev_exec' ? { allowCodingAgent: false } : {}),
      };
      await this.save({
        revision: state.revision + 1,
        projects: state.projects.map((p) => (p.id === projectId ? updated : p)),
      });
      return updated;
    });
    this.updates = task.then(() => undefined, () => undefined);
    return task;
  }

  async updateCodingPolicy(
    projectId: string,
    patch: { allowCodingAgent?: boolean; isolateWorktree?: boolean },
  ): Promise<MountedProjectRecord> {
    const task = this.updates.then(async () => {
      const state = await this.load();
      const existing = state.projects.find((p) => p.id === projectId);
      if (!existing) throw new Error('PROJECT_NOT_FOUND');
      const allowCodingAgent = patch.allowCodingAgent ?? existing.allowCodingAgent ?? false;
      if (allowCodingAgent && existing.tier !== 'dev_exec') {
        throw new Error('PROJECT_DEV_EXEC_REQUIRED_FOR_CODING_AGENT');
      }
      const updated: MountedProjectRecord = {
        ...existing,
        allowCodingAgent,
        isolateWorktree: patch.isolateWorktree ?? existing.isolateWorktree ?? true,
      };
      await this.save({
        revision: state.revision + 1,
        projects: state.projects.map((p) => (p.id === projectId ? updated : p)),
      });
      return updated;
    });
    this.updates = task.then(() => undefined, () => undefined);
    return task;
  }

  async getVerifiedMount(projectId: string): Promise<MountedProjectRecord> {
    return this.verifyMount(projectId);
  }

  async removeProject(projectId: string): Promise<boolean> {
    const task = this.updates.then(async () => {
      const state = await this.load();
      const next = state.projects.filter((p) => p.id !== projectId);
      if (next.length === state.projects.length) return false;
      await this.save({ revision: state.revision + 1, projects: next });
      return true;
    });
    this.updates = task.then(() => undefined, () => undefined);
    return task;
  }

  private async readGitBranch(projectRoot: string): Promise<string | undefined> {
    try {
      const head = (await readFile(join(projectRoot, '.git', 'HEAD'), 'utf8')).trim();
      if (head.startsWith('ref: refs/heads/')) return head.slice('ref: refs/heads/'.length).slice(0, 120);
      return head.slice(0, 12);
    } catch {
      return undefined;
    }
  }

  private async readGitHeadSha(projectRoot: string): Promise<string | undefined> {
    try {
      const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: projectRoot,
        timeout: 3_000,
        env: buildSanitizedChildEnv(projectRoot),
      });
      return stdout.trim() || undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Collects bounded (`<= 16 KiB` total) project metadata summaries for zero-blocking prompt context
   * and Cloud Edge Standby Hub presence.
   */
  async collectSummaries(): Promise<DesktopProjectMountSummary[]> {
    const records = await this.listRecords();
    const summaries: DesktopProjectMountSummary[] = [];
    for (const rec of records) {
      const gitBranch = await this.readGitBranch(rec.path);
      let topEntries: string[] = [];
      try {
        const dir = await opendir(rec.path);
        for await (const entry of dir) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
          topEntries.push(entry.isDirectory() ? `${entry.name}/` : entry.name);
          if (topEntries.length >= 24) break;
        }
      } catch {
        /* ignore unreadable dir */
      }
      topEntries.sort();
      let agentsExcerpt = '';
      try {
        const raw = await readFile(join(rec.path, 'AGENTS.md'), 'utf8');
        agentsExcerpt = raw.slice(0, 1_500);
      } catch {
        /* optional */
      }
      const summaryParts = [
        topEntries.length ? `Top-level: ${topEntries.join(', ')}` : '',
        agentsExcerpt ? `AGENTS.md:\n${agentsExcerpt}` : '',
      ].filter(Boolean);
      summaries.push({
        id: rec.id,
        label: rec.label,
        tier: rec.tier,
        ...(gitBranch ? { gitBranch } : {}),
        ...(summaryParts.length ? { summary: summaryParts.join('\n').slice(0, 2_048) } : {}),
        ...(rec.allowCodingAgent ? { allowCodingAgent: true, isolateWorktree: rec.isolateWorktree !== false } : {}),
      });
    }
    return summaries;
  }

  private async verifyMount(projectId: unknown): Promise<MountedProjectRecord> {
    if (typeof projectId !== 'string') throw new Error('PROJECT_NOT_AUTHORIZED');
    const state = await this.load();
    const mount = state.projects.find((p) => p.id === projectId);
    if (!mount) throw new Error('PROJECT_NOT_AUTHORIZED');
    const info = await lstat(mount.path);
    if (!info.isDirectory() || fileIdentity(info) !== mount.identity || (await realpath(mount.path)) !== mount.path) {
      throw new Error('PROJECT_NOT_AVAILABLE');
    }
    return mount;
  }

  private async resolveConfinedPath(
    mount: MountedProjectRecord,
    rawRelativePath: string,
    opts?: { allowRoot?: boolean },
  ): Promise<{ absPath: string; relPath: string }> {
    if (rawRelativePath.includes('\0')) throw new Error('PROJECT_PATH_DENIED');
    const trimmed = rawRelativePath.trim();
    if (isAbsolute(trimmed)) throw new Error('PROJECT_PATH_DENIED');
    if (!trimmed && !opts?.allowRoot) throw new Error('PROJECT_PATH_DENIED');

    const canonicalRoot = await realpath(mount.path);
    const lexicalTarget = resolve(canonicalRoot, trimmed || '.');
    if (!isWithinRoot(canonicalRoot, lexicalTarget)) throw new Error('PROJECT_PATH_DENIED');

    const relNormalized = relative(canonicalRoot, lexicalTarget).replaceAll(sep, '/');
    if (relNormalized && isSensitiveProjectPath(relNormalized)) {
      throw new Error('PROJECT_SENSITIVE_FILE_BLOCKED');
    }

    // Verify nearest existing ancestor does not escape canonicalRoot via symlink
    let probe = lexicalTarget;
    while (true) {
      try {
        const realProbe = await realpath(probe);
        if (!isWithinRoot(canonicalRoot, realProbe)) throw new Error('PROJECT_SYMLINK_BLOCKED');
        const tail = relative(probe, lexicalTarget);
        const resolvedAbs = tail ? join(realProbe, tail) : realProbe;
        if (!isWithinRoot(canonicalRoot, resolvedAbs)) throw new Error('PROJECT_SYMLINK_BLOCKED');
        const finalRel = relative(canonicalRoot, resolvedAbs).replaceAll(sep, '/');
        if (finalRel && isSensitiveProjectPath(finalRel)) {
          throw new Error('PROJECT_SENSITIVE_FILE_BLOCKED');
        }
        return { absPath: resolvedAbs, relPath: finalRel };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        const parent = dirname(probe);
        if (parent === probe) throw new Error('PROJECT_PATH_DENIED');
        probe = parent;
      }
    }
  }

  private async handleList(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    const rel = typeof args.relativePath === 'string' ? args.relativePath : '';
    const { absPath, relPath } = await this.resolveConfinedPath(mount, rel, { allowRoot: true });
    const dirInfo = await lstat(absPath);
    if (!dirInfo.isDirectory()) return jsonErr('PROJECT_NOT_A_DIRECTORY');

    const entries: Array<{ name: string; kind: 'file' | 'directory'; size?: number }> = [];
    let truncated = false;
    const stream = await opendir(absPath);
    for await (const entry of stream) {
      signal.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const childRel = relPath ? `${relPath}/${entry.name}` : entry.name;
      if (isSensitiveProjectPath(childRel)) continue;
      if (entries.length >= MAX_LIST_ENTRIES) {
        truncated = true;
        break;
      }
      if (entry.isDirectory()) {
        entries.push({ name: entry.name.slice(0, 255), kind: 'directory' });
      } else if (entry.isFile()) {
        const st = await stat(join(absPath, entry.name)).catch(() => undefined);
        entries.push({
          name: entry.name.slice(0, 255),
          kind: 'file',
          ...(st ? { size: st.size } : {}),
        });
      }
    }
    entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1));
    return jsonOk({ entries, truncated });
  }

  private async handleRead(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    const { absPath } = await this.resolveConfinedPath(mount, String(args.relativePath ?? ''));
    const info = await lstat(absPath);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
      return jsonErr('PROJECT_FILE_UNAVAILABLE');
    }
    if (info.size > 4 * 1024 * 1024) {
      return jsonErr('PROJECT_FILE_TOO_LARGE', 'File exceeds 4 MiB read limit');
    }
    signal.throwIfAborted();
    const rawBuffer = await readFile(absPath);
    if (rawBuffer.includes(0)) {
      return jsonErr('PROJECT_BINARY_FILE', 'Binary files cannot be read as UTF-8 text');
    }
    const fullText = rawBuffer.toString('utf8');
    const version = sha256Hex(rawBuffer);
    const allLines = fullText.split('\n');
    const startLine = typeof args.startLine === 'number' ? Math.max(1, Math.trunc(args.startLine)) : 1;
    const endLine = typeof args.endLine === 'number' ? Math.min(allLines.length, Math.trunc(args.endLine)) : allLines.length;
    let sliced = allLines.slice(startLine - 1, Math.max(startLine - 1, endLine)).join('\n');
    let truncated = startLine > 1 || endLine < allLines.length;
    if (Buffer.byteLength(sliced, 'utf8') > DESKTOP_PROJECT_MAX_TEXT_BYTES) {
      sliced = Buffer.from(sliced, 'utf8').subarray(0, DESKTOP_PROJECT_MAX_TEXT_BYTES).toString('utf8');
      truncated = true;
    }
    return jsonOk({
      version,
      bytes: rawBuffer.length,
      text: sliced,
      totalLines: allLines.length,
      truncated,
    });
  }

  private async handleGrep(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    const query = String(args.query ?? '').trim();
    if (!query) return jsonErr('PROJECT_INVALID_QUERY');
    const rel = typeof args.relativePath === 'string' ? args.relativePath : '';
    const { absPath } = await this.resolveConfinedPath(mount, rel, { allowRoot: true });
    const useRegex = args.regex === true;
    const caseSensitive = args.caseSensitive === true;
    const maxMatches = Math.min(
      MAX_GREP_MATCHES,
      Math.max(1, typeof args.maxMatches === 'number' ? Math.trunc(args.maxMatches) : 50),
    );

    let matcher: (line: string) => boolean;
    try {
      if (useRegex) {
        const re = new RegExp(query, caseSensitive ? '' : 'i');
        matcher = (line) => re.test(line);
      } else {
        const needle = caseSensitive ? query : query.toLowerCase();
        matcher = (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle);
      }
    } catch {
      return jsonErr('PROJECT_INVALID_REGEX');
    }

    const matches: Array<{ path: string; line: number; text: string }> = [];
    let truncated = false;
    let walkedFiles = 0;
    const canonicalRoot = await realpath(mount.path);
    const queue: string[] = [absPath];

    while (queue.length > 0 && !truncated) {
      signal.throwIfAborted();
      const current = queue.pop()!;
      const info = await lstat(current).catch(() => undefined);
      if (!info || info.isSymbolicLink()) continue;

      if (info.isDirectory()) {
        const stream = await opendir(current).catch(() => undefined);
        if (!stream) continue;
        for await (const entry of stream) {
          signal.throwIfAborted();
          if (entry.isSymbolicLink()) continue;
          if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.next') {
            continue;
          }
          const childAbs = join(current, entry.name);
          const childRel = relative(canonicalRoot, childAbs).replaceAll(sep, '/');
          if (isSensitiveProjectPath(childRel)) continue;
          if (entry.isDirectory()) {
            queue.push(childAbs);
          } else if (entry.isFile()) {
            walkedFiles += 1;
            if (walkedFiles > MAX_GREP_FILES_WALKED) {
              truncated = true;
              break;
            }
            const st = await stat(childAbs).catch(() => undefined);
            if (!st || st.size > 512 * 1024) continue;
            const buf = await readFile(childAbs).catch(() => undefined);
            if (!buf || buf.includes(0)) continue;
            const lines = buf.toString('utf8').split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (matcher(lines[i]!)) {
                matches.push({
                  path: childRel.slice(0, 1024),
                  line: i + 1,
                  text: lines[i]!.slice(0, 512),
                });
                if (matches.length >= maxMatches) {
                  truncated = true;
                  break;
                }
              }
            }
            if (truncated) break;
          }
        }
      } else if (info.isFile()) {
        const childRel = relative(canonicalRoot, current).replaceAll(sep, '/');
        if (!isSensitiveProjectPath(childRel) && info.size <= 512 * 1024) {
          const buf = await readFile(current).catch(() => undefined);
          if (buf && !buf.includes(0)) {
            const lines = buf.toString('utf8').split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (matcher(lines[i]!)) {
                matches.push({
                  path: childRel.slice(0, 1024),
                  line: i + 1,
                  text: lines[i]!.slice(0, 512),
                });
                if (matches.length >= maxMatches) {
                  truncated = true;
                  break;
                }
              }
            }
          }
        }
      }
    }

    return jsonOk({ matches, truncated });
  }

  private async handleGitStatusDiff(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    const branch = await this.readGitBranch(mount.path);
    if (!branch) {
      return jsonOk({ isGitRepo: false, branch: '', status: '', diff: '', truncated: false });
    }
    const staged = args.staged === true;
    let relFilter: string | undefined;
    if (typeof args.relativePath === 'string' && args.relativePath.trim()) {
      const resolved = await this.resolveConfinedPath(mount, args.relativePath);
      relFilter = resolved.relPath;
    }
    const env = buildSanitizedChildEnv(mount.path);
    const [headSha, statusRes, diffRes] = await Promise.all([
      this.readGitHeadSha(mount.path),
      execFileAsync('git', ['status', '--short', ...(relFilter ? ['--', relFilter] : [])], {
        cwd: mount.path,
        timeout: 10_000,
        maxBuffer: 128 * 1024,
        signal,
        env,
      }).catch(() => ({ stdout: '' })),
      execFileAsync('git', ['diff', ...(staged ? ['--cached'] : []), ...(relFilter ? ['--', relFilter] : [])], {
        cwd: mount.path,
        timeout: 10_000,
        maxBuffer: 512 * 1024,
        signal,
        env,
      }).catch(() => ({ stdout: '' })),
    ]);

    const status = statusRes.stdout.slice(0, 8_192);
    const rawDiff = diffRes.stdout;
    const truncated = Buffer.byteLength(rawDiff, 'utf8') > DESKTOP_PROJECT_MAX_OUTPUT_BYTES;
    const diff = truncated ? rawDiff.slice(0, DESKTOP_PROJECT_MAX_OUTPUT_BYTES) : rawDiff;

    return jsonOk({
      isGitRepo: true,
      branch,
      ...(headSha ? { headSha } : {}),
      status,
      diff,
      truncated,
    });
  }

  private async handleWrite(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    if (mount.tier === 'read_only') {
      return jsonErr(
        'PROJECT_WRITE_FORBIDDEN',
        `Project "${mount.label}" is mounted as read_only. Upgrade its permission to code_edit in Desktop Settings.`,
      );
    }
    const { absPath, relPath } = await this.resolveConfinedPath(mount, String(args.relativePath ?? ''));
    if (!relPath) return jsonErr('PROJECT_PATH_DENIED');
    const nextText = String(args.text ?? '');
    if (Buffer.byteLength(nextText, 'utf8') > DESKTOP_PROJECT_MAX_TEXT_BYTES) {
      return jsonErr('PROJECT_WRITE_TOO_LARGE');
    }
    const expectedVersion = args.expectedVersion === null ? null : String(args.expectedVersion);

    let beforeText = '';
    try {
      const info = await lstat(absPath);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
        return jsonErr('PROJECT_FILE_UNAVAILABLE');
      }
      const existingBytes = await readFile(absPath);
      const currentVersion = sha256Hex(existingBytes);
      if (expectedVersion === null || currentVersion !== expectedVersion) {
        return jsonErr('PROJECT_VERSION_CONFLICT', 'File changed on disk since last read.');
      }
      beforeText = existingBytes.toString('utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      if (expectedVersion !== null) {
        return jsonErr('PROJECT_VERSION_CONFLICT', 'Target file does not exist.');
      }
    }

    signal.throwIfAborted();
    const gitBaselineSha = await this.readGitHeadSha(mount.path);
    await mkdir(dirname(absPath), { recursive: true });
    await writeTextAtomic(absPath, nextText);
    const bytes = Buffer.byteLength(nextText, 'utf8');
    const version = sha256Hex(nextText);
    const diff = buildSimpleUnifiedDiff(relPath, beforeText, nextText);
    return jsonOk({
      version,
      bytes,
      diff,
      ...(gitBaselineSha ? { gitBaselineSha } : {}),
    });
  }

  private async handleApplyPatch(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    if (mount.tier === 'read_only') {
      return jsonErr(
        'PROJECT_WRITE_FORBIDDEN',
        `Project "${mount.label}" is mounted as read_only. Upgrade its permission to code_edit in Desktop Settings.`,
      );
    }
    const { absPath, relPath } = await this.resolveConfinedPath(mount, String(args.relativePath ?? ''));
    if (!relPath) return jsonErr('PROJECT_PATH_DENIED');
    const info = await lstat(absPath).catch(() => undefined);
    if (!info || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
      return jsonErr('PROJECT_FILE_NOT_FOUND');
    }
    const existingBytes = await readFile(absPath);
    const currentVersion = sha256Hex(existingBytes);
    if (typeof args.expectedVersion === 'string' && args.expectedVersion !== currentVersion) {
      return jsonErr('PROJECT_VERSION_CONFLICT', 'File changed on disk since last read.');
    }

    const beforeText = existingBytes.toString('utf8');
    const edits = Array.isArray(args.edits) ? (args.edits as Array<{ target: string; replacement: string }>) : [];
    if (edits.length === 0) return jsonErr('PROJECT_EMPTY_PATCH');

    let updatedText = beforeText;
    let appliedEdits = 0;
    for (const edit of edits) {
      if (!edit.target || !updatedText.includes(edit.target)) {
        return jsonErr('PROJECT_PATCH_TARGET_NOT_FOUND', 'One or more patch targets did not match current file content.');
      }
      updatedText = updatedText.replace(edit.target, () => edit.replacement);
      appliedEdits += 1;
    }

    if (Buffer.byteLength(updatedText, 'utf8') > DESKTOP_PROJECT_MAX_TEXT_BYTES) {
      return jsonErr('PROJECT_WRITE_TOO_LARGE');
    }

    signal.throwIfAborted();
    const gitBaselineSha = await this.readGitHeadSha(mount.path);
    await writeTextAtomic(absPath, updatedText);
    return jsonOk({
      version: sha256Hex(updatedText),
      bytes: Buffer.byteLength(updatedText, 'utf8'),
      appliedEdits,
      diff: buildSimpleUnifiedDiff(relPath, beforeText, updatedText),
      ...(gitBaselineSha ? { gitBaselineSha } : {}),
    });
  }

  private async handleRunCommand(args: Record<string, unknown>, signal: AbortSignal) {
    const mount = await this.verifyMount(args.projectId);
    if (mount.tier !== 'dev_exec') {
      return jsonErr(
        'PROJECT_EXEC_FORBIDDEN',
        `Project "${mount.label}" is mounted as ${mount.tier}. Upgrade to dev_exec in Desktop Settings to allow running commands.`,
      );
    }
    const argv = Array.isArray(args.argv) ? args.argv.map(String) : [];
    if (argv.length === 0 || !argv[0]) return jsonErr('PROJECT_INVALID_COMMAND');

    const relativeCwd = typeof args.relativeCwd === 'string' && args.relativeCwd.trim()
      ? args.relativeCwd.trim()
      : undefined;
    const cwd = relativeCwd
      ? (await this.resolveConfinedPath(mount, relativeCwd, { allowRoot: true })).absPath
      : mount.path;

    const safety = classifyCommandSafety(argv);
    if (!safety.autoAllow) {
      // Check for a fresh, single-use, HMAC-signed remote approval bound to this exact command & endpoint session
      const remoteApproval = args.remoteApproval && typeof args.remoteApproval === 'object'
        ? (args.remoteApproval as {
            approvalId?: unknown;
            approved?: unknown;
            argsHash?: unknown;
            approvedAt?: unknown;
            signature?: unknown;
          })
        : undefined;
      const expectedArgsHash = sha256Hex(JSON.stringify([mount.id, argv, relativeCwd ?? '']));
      const nowMs = Date.now();
      const approvalId = typeof remoteApproval?.approvalId === 'string' ? remoteApproval.approvalId : '';
      const signature = typeof remoteApproval?.signature === 'string' ? remoteApproval.signature : '';
      const approvedAt = typeof remoteApproval?.approvedAt === 'number' ? remoteApproval.approvedAt : 0;
      const signatureValid = Boolean(
        this.options.verifyRemoteApprovalSignature
        && approvalId
        && signature
        && this.options.verifyRemoteApprovalSignature({
          approvalId,
          argsHash: expectedArgsHash,
          approvedAt,
          signature,
        }),
      );
      const remoteApprovedValid = Boolean(
        remoteApproval?.approved === true
        && approvalId
        && !this.consumedApprovalIds.has(approvalId)
        && typeof remoteApproval.argsHash === 'string'
        && remoteApproval.argsHash === expectedArgsHash
        && nowMs - approvedAt <= 120_000
        && approvedAt - nowMs <= 15_000
        && signatureValid,
      );

      if (remoteApprovedValid) {
        this.consumedApprovalIds.add(approvalId);
        if (this.consumedApprovalIds.size > 500) {
          const oldest = this.consumedApprovalIds.values().next().value;
          if (oldest) this.consumedApprovalIds.delete(oldest);
        }
      } else {
        const interactive = this.options.isDesktopInteractive ? this.options.isDesktopInteractive() : Boolean(this.options.confirmCommand);
        if (!interactive || !this.options.confirmCommand) {
          return jsonErr('PROJECT_REMOTE_APPROVAL_REQUIRED', safety.reason);
        }
        const approved = await this.options.confirmCommand(
          {
            projectId: mount.id,
            projectLabel: mount.label,
            argv,
            cwd,
            reason: safety.reason,
          },
          signal,
        );
        if (!approved) {
          return jsonErr('PROJECT_COMMAND_DENIED', 'Command was declined by the desktop user.');
        }
      }
    }

    const timeoutMs = Math.min(120_000, Math.max(1_000, typeof args.timeoutMs === 'number' ? args.timeoutMs : 60_000));
    const startedAt = Date.now();
    const loginPath = await resolveLoginShellPath().catch(() => undefined);

    return new Promise<ReturnType<typeof jsonOk>>((resolvePromise) => {
      const child = spawn(argv[0]!, argv.slice(1), {
        cwd,
        shell: false,
        env: buildSanitizedChildEnv(mount.path, loginPath),
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let truncated = false;
      let settled = false;

      const appendChunk = (current: string, chunk: Buffer): string => {
        const next = current + chunk.toString('utf8');
        if (Buffer.byteLength(next, 'utf8') > DESKTOP_PROJECT_MAX_OUTPUT_BYTES) {
          truncated = true;
          return next.slice(0, DESKTOP_PROJECT_MAX_OUTPUT_BYTES);
        }
        return next;
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = appendChunk(stdout, chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = appendChunk(stderr, chunk);
      });

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        resolvePromise(
          jsonOk({
            exitCode,
            stdout,
            stderr,
            truncated,
            durationMs: Math.max(0, Date.now() - startedAt),
          }),
        );
      };

      const killChild = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* ignore */
        }
      };

      const onAbort = () => {
        killChild();
        finish(-1);
      };
      signal.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        truncated = true;
        stderr = `${stderr}\n[Command timed out after ${timeoutMs}ms]`.slice(0, DESKTOP_PROJECT_MAX_OUTPUT_BYTES);
        killChild();
        finish(-1);
      }, timeoutMs);

      child.on('error', (err) => {
        stderr = `${stderr}\n${err.message}`.trim().slice(0, DESKTOP_PROJECT_MAX_OUTPUT_BYTES);
        finish(-1);
      });
      child.on('close', (code) => {
        finish(typeof code === 'number' ? code : -1);
      });
    });
  }

  definitions(): EndpointToolDefinition[] {
    const byName = new Map(desktopProjectDescriptors().map((d) => [d.name, d]));
    const wrap = (
      name: string,
      handler: (args: Record<string, unknown>, signal: AbortSignal) => Promise<ReturnType<typeof jsonOk | typeof jsonErr>>,
    ): EndpointToolDefinition => {
      const descriptor = byName.get(name);
      if (!descriptor) throw new Error(`Missing project descriptor: ${name}`);
      return {
        descriptor,
        execute: async (args, context) => {
          const projectId = typeof args.projectId === 'string' ? args.projectId : undefined;
          const summary = name === 'desktop.project.run_command' && Array.isArray(args.argv)
            ? args.argv.map(String).join(' ').slice(0, 160)
            : typeof args.relativePath === 'string'
              ? args.relativePath.slice(0, 160)
              : typeof args.query === 'string'
                ? `grep: ${args.query.slice(0, 120)}`
                : name;
          try {
            const res = await handler(args, context.signal);
            const first = res.content[0];
            const val = first && first.type === 'json' && first.value && typeof first.value === 'object'
              ? (first.value as { ok?: boolean; error?: string; result?: { exitCode?: number } })
              : undefined;
            this.options.onAudit?.({
              ts: Date.now(),
              toolName: name,
              projectId,
              summary,
              ok: val?.ok === true && (val.result?.exitCode ?? 0) === 0,
              ...(val?.result?.exitCode ? { error: 'COMMAND_EXIT_' + val.result.exitCode } : {}),
              ...(val?.ok === false && val.error ? { error: val.error } : {}),
            });
            return res;
          } catch (err) {
            const code = err instanceof Error ? err.message : 'PROJECT_OPERATION_FAILED';
            this.options.onAudit?.({
              ts: Date.now(),
              toolName: name,
              projectId,
              summary,
              ok: false,
              error: code,
            });
            if (/^PROJECT_[A-Z_]+$/.test(code)) {
              return jsonErr(code);
            }
            return jsonErr('PROJECT_OPERATION_FAILED', code);
          }
        },
      };
    };

    return [
      wrap('desktop.project.list_mounts', async () => jsonOk({ projects: await this.collectSummaries() })),
      wrap('desktop.project.list', (args, signal) => this.handleList(args, signal)),
      wrap('desktop.project.read', (args, signal) => this.handleRead(args, signal)),
      wrap('desktop.project.grep', (args, signal) => this.handleGrep(args, signal)),
      wrap('desktop.project.git_status_diff', (args, signal) => this.handleGitStatusDiff(args, signal)),
      wrap('desktop.project.write', (args, signal) => this.handleWrite(args, signal)),
      wrap('desktop.project.apply_patch', (args, signal) => this.handleApplyPatch(args, signal)),
      wrap('desktop.project.run_command', (args, signal) => this.handleRunCommand(args, signal)),
    ];
  }
}
