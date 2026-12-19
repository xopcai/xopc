import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { isProjectWorkspaceTrusted, type ProjectTrustStore } from '../../project-trust/trust-store.js';
import { createLogger } from '../../utils/logger.js';
import { evaluateExecPolicy } from '../sandbox/exec-policy.js';
import { prepareSafeToolEnv } from '../sandbox/sanitize-env-vars.js';

export interface RepoHooksTrustOptions {
  trustStore?: ProjectTrustStore;
  isWorkspaceTrusted?: (path: string) => boolean | null | undefined;
}

const execFileAsync = promisify(execFile);
const log = createLogger('Coding:RepoHooks');

export interface RepoCodingHookSpec {
  name: string;
  command: string;
  /** Optional file extensions (e.g. [".ts", ".tsx"]) for postEdit matching. */
  extensions?: string[];
  /** Timeout in milliseconds (clamped to 1_000..15_000, default 8_000). */
  timeoutMs?: number;
}

export interface RepoCodingHooksConfig {
  postEdit?: RepoCodingHookSpec[];
  preFinish?: RepoCodingHookSpec[];
}

export interface RepoHookExecutionResult {
  name: string;
  command: string;
  ok: boolean;
  exitCode: number;
  output: string;
  durationMs: number;
  blockedReason?: string;
}

const HOOKS_CONFIG_REL_PATH = '.xopc/hooks.json';
const MAX_HOOK_OUTPUT_CHARS = 2_000;
const MAX_HOOK_TIMEOUT_MS = 15_000;
const DEFAULT_HOOK_TIMEOUT_MS = 8_000;
const MAX_HOOKS_PER_STAGE = 4;

function normalizeHookSpecs(raw: unknown): RepoCodingHookSpec[] {
  if (!Array.isArray(raw)) return [];
  const specs: RepoCodingHookSpec[] = [];
  for (const item of raw) {
    if (specs.length >= MAX_HOOKS_PER_STAGE) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const command = typeof rec.command === 'string' ? rec.command.trim() : '';
    if (!name || !command) continue;
    const extensions = Array.isArray(rec.extensions)
      ? rec.extensions
        .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
        .map(e => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
      : undefined;
    const timeoutMs = typeof rec.timeoutMs === 'number' && Number.isFinite(rec.timeoutMs)
      ? Math.max(1_000, Math.min(MAX_HOOK_TIMEOUT_MS, Math.floor(rec.timeoutMs)))
      : DEFAULT_HOOK_TIMEOUT_MS;
    specs.push({ name, command, ...(extensions?.length ? { extensions } : {}), timeoutMs });
  }
  return specs;
}

export async function loadRepoCodingHooks(
  workspace: string,
  trust?: RepoHooksTrustOptions,
): Promise<RepoCodingHooksConfig | undefined> {
  const canonicalRoot = await realpath(workspace).catch(() => resolve(workspace));
  if (!isProjectWorkspaceTrusted(canonicalRoot, trust)) {
    return undefined;
  }
  const filePath = resolve(canonicalRoot, HOOKS_CONFIG_REL_PATH);
  if (!existsSync(filePath)) return undefined;
  try {
    const canonicalFile = await realpath(filePath);
    const rel = relative(canonicalRoot, canonicalFile);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      log.warn({ filePath, canonicalFile }, 'Refusing to load .xopc/hooks.json outside workspace');
      return undefined;
    }
    const raw = JSON.parse(await readFile(canonicalFile, 'utf8')) as Record<string, unknown>;
    const postEdit = normalizeHookSpecs(raw.postEdit);
    const preFinish = normalizeHookSpecs(raw.preFinish);
    if (postEdit.length === 0 && preFinish.length === 0) return undefined;
    return { postEdit, preFinish };
  } catch (error) {
    log.warn({ err: error, filePath }, 'Failed to parse .xopc/hooks.json; skipping repo hooks');
    return undefined;
  }
}

async function runSingleHook(workspace: string, spec: RepoCodingHookSpec): Promise<RepoHookExecutionResult> {
  const startedAt = Date.now();
  const policy = evaluateExecPolicy({ workspaceRoot: workspace, cwd: workspace, command: spec.command });
  if (!policy.allowed) {
    return {
      name: spec.name,
      command: spec.command,
      ok: false,
      exitCode: -1,
      output: '',
      durationMs: Date.now() - startedAt,
      blockedReason: policy.reason ?? 'Blocked by command policy',
    };
  }

  const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', spec.command] : ['-c', spec.command];
  try {
    const { stdout, stderr } = await execFileAsync(shell, shellArgs, {
      cwd: policy.effectiveCwd ?? workspace,
      env: policy.sanitizedEnv ?? prepareSafeToolEnv(process.env),
      timeout: spec.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
      maxBuffer: 512 * 1024,
    });
    const combined = [stdout, stderr].filter(Boolean).join('\n').trim().slice(0, MAX_HOOK_OUTPUT_CHARS);
    return {
      name: spec.name,
      command: spec.command,
      ok: true,
      exitCode: 0,
      output: combined,
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    const exitCode = typeof err.code === 'number' ? err.code : 1;
    const combined = [err.stdout, err.stderr, !err.stdout && !err.stderr ? err.message : '']
      .filter(Boolean)
      .join('\n')
      .trim()
      .slice(0, MAX_HOOK_OUTPUT_CHARS);
    return {
      name: spec.name,
      command: spec.command,
      ok: false,
      exitCode,
      output: combined,
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function runPostEditRepoHooks(
  workspace: string,
  modifiedPaths: readonly string[],
  trust?: RepoHooksTrustOptions,
): Promise<RepoHookExecutionResult[]> {
  if (modifiedPaths.length === 0) return [];
  const config = await loadRepoCodingHooks(workspace, trust);
  const hooks = config?.postEdit ?? [];
  if (hooks.length === 0) return [];

  const touchedExts = new Set(modifiedPaths.map(p => extname(p).toLowerCase()).filter(Boolean));
  const matched = hooks.filter(hook =>
    !hook.extensions?.length || hook.extensions.some(ext => touchedExts.has(ext)),
  );
  const results: RepoHookExecutionResult[] = [];
  for (const hook of matched) {
    results.push(await runSingleHook(workspace, hook));
  }
  return results;
}

export async function runPreFinishRepoHooks(
  workspace: string,
  trust?: RepoHooksTrustOptions,
): Promise<RepoHookExecutionResult[]> {
  const config = await loadRepoCodingHooks(workspace, trust);
  const hooks = config?.preFinish ?? [];
  const results: RepoHookExecutionResult[] = [];
  for (const hook of hooks) {
    results.push(await runSingleHook(workspace, hook));
  }
  return results;
}
