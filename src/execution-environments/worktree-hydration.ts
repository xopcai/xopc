import { copyFile, glob, lstat, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { runExec } from '../infra/exec.js';
import { runProcess } from '../process/run-process.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ExecutionEnvironment:Hydration');

const WORKTREE_INCLUDE_FILE = '.worktreeinclude';
const MAX_INCLUDE_CONFIG_BYTES = 64 * 1024;
const MAX_INCLUDE_COPY_BYTES = 50 * 1024 * 1024;
const MAX_INCLUDE_FILES = 200;
const COW_TIMEOUT_MS = 15_000;

export interface WorktreeHydrationResult {
  cowCloned: string[];
  includedFiles: string[];
  skippedCowReason?: 'unsupported_platform' | 'cross_volume' | 'cow_failed' | 'not_present';
  elapsedMs: number;
}

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return Boolean(rel) && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

function normalizeRelativePath(raw: string): string | null {
  const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!trimmed || trimmed === '.' || trimmed === '..') return null;
  if (trimmed.includes('\0') || trimmed.split('/').some((part) => part === '..')) return null;
  if (trimmed === '.git' || trimmed.startsWith('.git/')) return null;
  return trimmed;
}

export function parseWorktreeIncludePatterns(content: string): string[] {
  const patterns: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const normalized = line.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!normalized || normalized === '.' || normalized === '..' || normalized.split('/').includes('..')) continue;
    if (normalized === '.git' || normalized.startsWith('.git/')) continue;
    patterns.push(normalized);
  }
  return patterns;
}

async function filterGitIgnoredPaths(repositoryRoot: string, candidates: string[]): Promise<Set<string>> {
  const ignored = new Set<string>();
  if (candidates.length === 0) return ignored;
  const result = await runProcess({
    program: 'git',
    args: ['check-ignore', '--stdin', '-z'],
    cwd: repositoryRoot,
    input: `${candidates.join('\0')}\0`,
    timeoutMs: 10_000,
    maxOutputBytes: 4 * 1024 * 1024,
    terminationPolicy: 'tree',
  });
  // git check-ignore exits 0 when at least one path is ignored, 1 when none are ignored.
  if (result.exitCode !== 0 && result.exitCode !== 1) return ignored;
  for (const item of result.stdout.split('\0')) {
    const normalized = item.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalized) ignored.add(normalized);
  }
  return ignored;
}

async function tryCowCloneDirectory(
  sourceDir: string,
  targetDir: string,
  sameVolume: boolean,
): Promise<{ ok: true } | { ok: false; reason: 'unsupported_platform' | 'cross_volume' | 'cow_failed' }> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return { ok: false, reason: 'unsupported_platform' };
  }
  if (!sameVolume) {
    return { ok: false, reason: 'cross_volume' };
  }
  const args = process.platform === 'darwin'
    ? ['-cRP', '--', sourceDir, targetDir]
    : ['-a', '--reflink=always', '--', sourceDir, targetDir];
  try {
    await mkdir(dirname(targetDir), { recursive: true });
    await runExec('cp', args, { timeoutMs: COW_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
    return { ok: true };
  } catch (error) {
    // Always remove partially cloned directories so the worktree never keeps a corrupted tree.
    await rm(targetDir, { recursive: true, force: true }).catch(() => undefined);
    log.debug(
      { err: error, sourceDir, targetDir, platform: process.platform },
      'Copy-on-write directory clone skipped',
    );
    return { ok: false, reason: 'cow_failed' };
  }
}

async function hasSafeWorktreeDestination(canonicalWorktree: string, relPath: string): Promise<boolean> {
  if (!relPath || relPath.includes('\0') || relPath.includes('\\')) return false;
  const parts = relPath.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  let cursor = canonicalWorktree;
  for (const part of parts) {
    if (part === '.' || part === '..') return false;
    cursor = join(cursor, part);
    const info = await lstat(cursor).catch(() => null);
    if (!info) break;
    if (info.isSymbolicLink()) return false;
  }
  const dstPath = resolve(canonicalWorktree, relPath);
  if (!isInsideRoot(canonicalWorktree, dstPath)) return false;
  // Walk up to the deepest existing ancestor and confirm realpath remains inside canonicalWorktree.
  let probe = dirname(dstPath);
  while (probe !== canonicalWorktree && probe !== dirname(probe)) {
    const realProbe = await realpath(probe).catch(() => null);
    if (realProbe) {
      return isInsideRoot(canonicalWorktree, realProbe);
    }
    probe = dirname(probe);
  }
  return probe === canonicalWorktree;
}

async function copySmallIncludedDirectory(
  canonicalRepo: string,
  canonicalWorktree: string,
  sourceDir: string,
  targetDir: string,
  budget: { remainingBytes: number; remainingFiles: number },
): Promise<boolean> {
  const stack: Array<{ src: string; dst: string }> = [{ src: sourceDir, dst: targetDir }];
  const copied: Array<{ src: string; dst: string }> = [];
  const visitedDirs = new Set<string>();
  const rootStat = await stat(sourceDir).catch(() => null);
  if (rootStat) visitedDirs.add(`${rootStat.dev}:${rootStat.ino}`);
  let pendingBytes = 0;

  while (stack.length > 0) {
    const current = stack.pop()!;
    const entries = await readdir(current.src, { withFileTypes: true }).catch(() => null);
    if (!entries) return false;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const srcChild = join(current.src, entry.name);
      const dstChild = join(current.dst, entry.name);
      if (!isInsideRoot(canonicalWorktree, dstChild)) continue;
      const realChild = await realpath(srcChild).catch(() => null);
      if (!realChild || !isInsideRoot(canonicalRepo, realChild)) continue;
      const childStat = await stat(realChild).catch(() => null);
      if (!childStat) continue;
      if (childStat.isDirectory()) {
        const inodeKey = `${childStat.dev}:${childStat.ino}`;
        if (visitedDirs.has(inodeKey)) continue;
        visitedDirs.add(inodeKey);
        stack.push({ src: realChild, dst: dstChild });
      } else if (childStat.isFile()) {
        if (copied.length + 1 > budget.remainingFiles || pendingBytes + childStat.size > budget.remainingBytes) {
          return false;
        }
        pendingBytes += childStat.size;
        copied.push({ src: realChild, dst: dstChild });
      }
    }
  }

  for (const item of copied) {
    const relTarget = relative(canonicalWorktree, item.dst).replaceAll('\\', '/');
    if (!await hasSafeWorktreeDestination(canonicalWorktree, relTarget)) continue;
    await mkdir(dirname(item.dst), { recursive: true });
    await copyFile(item.src, item.dst);
  }
  budget.remainingBytes -= pendingBytes;
  budget.remainingFiles -= copied.length;
  return copied.length > 0;
}

async function expandIncludeCandidates(repositoryRoot: string, patterns: string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const pattern of patterns) {
    const hasGlobChars = /[*?[\]{}]/.test(pattern);
    if (!hasGlobChars) {
      const normalized = normalizeRelativePath(pattern);
      if (normalized) {
        const full = resolve(repositoryRoot, normalized);
        const exists = await lstat(full).then(() => true, () => false);
        if (exists) found.add(normalized);
      }
      continue;
    }
    const skipNodeModules = !pattern.includes('node_modules');
    try {
      for await (const match of glob(pattern, {
        cwd: repositoryRoot,
        exclude: (entry) => entry === '.git' || (skipNodeModules && entry === 'node_modules'),
      })) {
        const normalized = normalizeRelativePath(match);
        if (normalized) found.add(normalized);
        if (found.size >= MAX_INCLUDE_FILES) break;
      }
    } catch (error) {
      log.debug({ err: error, pattern, repositoryRoot }, 'Invalid .worktreeinclude glob pattern skipped');
    }
    if (found.size >= MAX_INCLUDE_FILES) break;
  }
  return [...found];
}

/**
 * Hydrate a newly created managed worktree with:
 * 1) Git-ignored local config files listed in `.worktreeinclude` (Claude Code compatible), and
 * 2) Same-volume Copy-on-Write (APFS / Reflink) root `node_modules` when ignored and present.
 * Never mutates the source checkout and never falls back to a full byte-copy of `node_modules`.
 */
export async function hydrateManagedWorktree(input: {
  repositoryRoot: string;
  worktreePath: string;
}): Promise<WorktreeHydrationResult> {
  const startedAt = Date.now();
  const cowCloned: string[] = [];
  const includedFiles: string[] = [];

  const [canonicalRepo, canonicalWorktree, repoStat, worktreeStat] = await Promise.all([
    realpath(input.repositoryRoot).catch(() => resolve(input.repositoryRoot)),
    realpath(input.worktreePath).catch(() => resolve(input.worktreePath)),
    stat(input.repositoryRoot).catch(() => null),
    stat(input.worktreePath).catch(() => null),
  ]);
  const sameVolume = Boolean(repoStat && worktreeStat && repoStat.dev === worktreeStat.dev);

  // 1. Apply `.worktreeinclude` (strictly restricted to Git-ignored paths inside repositoryRoot).
  const includePath = join(canonicalRepo, WORKTREE_INCLUDE_FILE);
  const includeStat = await lstat(includePath).catch(() => null);
  if (includeStat?.isFile() && includeStat.size <= MAX_INCLUDE_CONFIG_BYTES) {
    const raw = await readFile(includePath, 'utf8').catch(() => '');
    const patterns = parseWorktreeIncludePatterns(raw);
    const candidates = await expandIncludeCandidates(canonicalRepo, patterns);
    const ignoredSet = await filterGitIgnoredPaths(canonicalRepo, candidates);

    const budget = { remainingBytes: MAX_INCLUDE_COPY_BYTES, remainingFiles: MAX_INCLUDE_FILES };
    for (const relPath of candidates) {
      if (!ignoredSet.has(relPath)) continue;
      if (!await hasSafeWorktreeDestination(canonicalWorktree, relPath)) continue;
      const srcPath = resolve(canonicalRepo, relPath);
      const dstPath = resolve(canonicalWorktree, relPath);
      const srcLstat = await lstat(srcPath).catch(() => null);
      if (!srcLstat) continue;

      // Reject symlinks escaping the repository root.
      if (srcLstat.isSymbolicLink()) {
        const realTarget = await realpath(srcPath).catch(() => null);
        if (!realTarget || !isInsideRoot(canonicalRepo, realTarget)) continue;
      }
      const realSrc = await realpath(srcPath).catch(() => null);
      if (!realSrc || !isInsideRoot(canonicalRepo, realSrc)) continue;
      if (await lstat(dstPath).then(() => true, () => false)) continue;

      const targetStat = await stat(realSrc).catch(() => null);
      if (!targetStat) continue;

      if (targetStat.isDirectory()) {
        const cloned = await tryCowCloneDirectory(realSrc, dstPath, sameVolume);
        if (cloned.ok) {
          cowCloned.push(relPath);
        } else if (basename(relPath) !== 'node_modules') {
          const copied = await copySmallIncludedDirectory(canonicalRepo, canonicalWorktree, realSrc, dstPath, budget).catch(() => false);
          if (copied) includedFiles.push(relPath);
        }
        continue;
      }
      if (!targetStat.isFile()) continue;
      if (targetStat.size > budget.remainingBytes || budget.remainingFiles <= 0) continue;

      try {
        await mkdir(dirname(dstPath), { recursive: true });
        await copyFile(realSrc, dstPath);
        budget.remainingBytes -= targetStat.size;
        budget.remainingFiles -= 1;
        includedFiles.push(relPath);
      } catch (error) {
        log.debug({ err: error, relPath, dstPath }, 'Failed to copy .worktreeinclude file');
      }
    }
  }

  // 2. Zero-copy CoW clone of Git-ignored root `node_modules` (only when same-volume CoW is supported).
  let skippedCowReason: WorktreeHydrationResult['skippedCowReason'];
  const rootNodeModulesSrc = join(canonicalRepo, 'node_modules');
  const rootNodeModulesDst = join(input.worktreePath, 'node_modules');
  const nodeModulesLstat = await lstat(rootNodeModulesSrc).catch(() => null);
  const alreadyCloned = cowCloned.includes('node_modules') || await lstat(rootNodeModulesDst).then(() => true, () => false);

  if (alreadyCloned) {
    // Already hydrated via `.worktreeinclude` or present.
  } else if (!nodeModulesLstat || !nodeModulesLstat.isDirectory() || nodeModulesLstat.isSymbolicLink()) {
    skippedCowReason = 'not_present';
  } else {
    const ignored = await filterGitIgnoredPaths(canonicalRepo, ['node_modules']);
    if (ignored.has('node_modules')) {
      const cloned = await tryCowCloneDirectory(rootNodeModulesSrc, rootNodeModulesDst, sameVolume);
      if (cloned.ok) cowCloned.push('node_modules');
      else skippedCowReason = cloned.reason;
    }
  }

  const elapsedMs = Date.now() - startedAt;
  if (cowCloned.length > 0 || includedFiles.length > 0) {
    log.info(
      {
        repositoryRoot: canonicalRepo,
        worktreePath: input.worktreePath,
        cowCloned,
        includedCount: includedFiles.length,
        elapsedMs,
      },
      `Hydrated managed worktree (${cowCloned.length} CoW dir(s), ${includedFiles.length} included file(s) in ${elapsedMs}ms)`,
    );
  }
  return {
    cowCloned,
    includedFiles,
    ...(skippedCowReason ? { skippedCowReason } : {}),
    elapsedMs,
  };
}
