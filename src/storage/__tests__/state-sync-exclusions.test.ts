import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  buildResticExcludeFileContent,
  buildResticExcludePatterns,
  CLOUD_CELL_STATE_INITIALIZED_MARKER,
  CLOUD_STATE_SYNC_EXTRA_EXCLUDES,
  parseTenantWorkspaceIgnorePatterns,
  readTenantWorkspaceIgnorePatterns,
  STATE_OMIT_ONLINE_TOP_LEVEL_DIRS,
  STATE_OMIT_TOP_LEVEL_DIRS,
  STATE_OMIT_TOP_LEVEL_FILES,
  WORKSPACE_REBUILDABLE_CACHE_EXCLUDES,
  WORKSPACE_SYNC_IGNORE_FILENAME,
} from '../state-sync-exclusions.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('state-sync-exclusions', () => {
  const stateDir = '/home/node/.xopc';

  it('anchors every restic exclude pattern to the resolved absolute stateDir path', () => {
    const patterns = buildResticExcludePatterns(`${stateDir}/`);
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      expect(pattern.startsWith(`${stateDir}/`)).toBe(true);
    }
  });

  it('excludes sqlite files, transient caches, and extension node_modules while preserving user assets', () => {
    const patterns = new Set(buildResticExcludePatterns(stateDir));

    for (const dir of [...STATE_OMIT_TOP_LEVEL_DIRS, ...STATE_OMIT_ONLINE_TOP_LEVEL_DIRS]) {
      expect(patterns.has(`${stateDir}/${dir}`)).toBe(true);
    }
    for (const file of STATE_OMIT_TOP_LEVEL_FILES) {
      expect(patterns.has(`${stateDir}/${file}`)).toBe(true);
    }
    for (const extra of CLOUD_STATE_SYNC_EXTRA_EXCLUDES) {
      expect(patterns.has(`${stateDir}/${extra}`)).toBe(true);
    }

    expect(patterns.has(`${stateDir}/${CLOUD_CELL_STATE_INITIALIZED_MARKER}`)).toBe(true);
    expect(patterns.has(`${stateDir}/xopc.db`)).toBe(true);
    expect(patterns.has(`${stateDir}/xopc.db-wal`)).toBe(true);
    expect(patterns.has(`${stateDir}/.xopc.db-litestream`)).toBe(true);
    expect(patterns.has(`${stateDir}/locks`)).toBe(true);
    expect(patterns.has(`${stateDir}/lost+found`)).toBe(true);
    expect(patterns.has(`${stateDir}/extensions/*/node_modules`)).toBe(true);
    expect(patterns.has(`${stateDir}/workspace/node_modules`)).toBe(true);
    expect(patterns.has(`${stateDir}/workspace/**/node_modules`)).toBe(true);
    expect(patterns.has(`${stateDir}/workspace/.venv`)).toBe(true);
    for (const cachePattern of WORKSPACE_REBUILDABLE_CACHE_EXCLUDES) {
      expect(patterns.has(`${stateDir}/${cachePattern}`)).toBe(true);
    }

    // User-owned assets and nested workspace directories with similar names must never be excluded.
    for (const preserved of [
      `${stateDir}/xopc.json`,
      `${stateDir}/skills.json`,
      `${stateDir}/skills-lock.json`,
      `${stateDir}/skills`,
      `${stateDir}/plugins`,
      `${stateDir}/plugin-receipts`,
      `${stateDir}/plugin-revisions`,
      `${stateDir}/plugin-setup`,
      `${stateDir}/plugin-config`,
      `${stateDir}/plugin-auth`,
      `${stateDir}/plugin-data`,
      `${stateDir}/extensions`,
      `${stateDir}/local-apps`,
      `${stateDir}/credentials`,
      `${stateDir}/pi`,
      `${stateDir}/agents`,
      `${stateDir}/memory`,
      `${stateDir}/workspace`,
      `${stateDir}/workspace/my-project/logs`,
      `${stateDir}/workspace/my-project/cache`,
    ]) {
      expect(patterns.has(preserved)).toBe(false);
    }
  });

  it('formats newline-terminated restic exclude file content', () => {
    const content = buildResticExcludeFileContent(stateDir);
    expect(content.endsWith('\n')).toBe(true);
    const lines = content.trimEnd().split('\n');
    expect(lines).toEqual(buildResticExcludePatterns(stateDir));
  });

  it('parses tenant .xopc-sync-ignore safely anchored under workspace/ and rejects traversal/negation', () => {
    const raw = [
      '# comment line',
      '',
      'scratch/*.bin',
      './datasets/raw/',
      '/models/*.gguf',
      '../xopc.json',
      'foo/../bar',
      '!keep.txt',
      'scratch/*.bin', // duplicate
    ].join('\n');
    const parsed = parseTenantWorkspaceIgnorePatterns(raw, stateDir);
    expect(parsed).toEqual([
      `${stateDir}/workspace/scratch/*.bin`,
      `${stateDir}/workspace/datasets/raw`,
      `${stateDir}/workspace/models/*.gguf`,
    ]);

    const combined = buildResticExcludePatterns(stateDir, parsed);
    expect(combined).toContain(`${stateDir}/workspace/scratch/*.bin`);
    expect(combined).not.toContain(`${stateDir}/xopc.json`);
  });

  it('reads workspace/.xopc-sync-ignore from disk with mtimeMs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-excl-test-'));
    tempDirs.push(dir);
    expect(readTenantWorkspaceIgnorePatterns(dir)).toEqual({ patterns: [], mtimeMs: null });

    mkdirSync(join(dir, 'workspace'), { recursive: true });
    writeFileSync(join(dir, 'workspace', WORKSPACE_SYNC_IGNORE_FILENAME), 'build/**\n# ignore\n*.iso\n');
    const res = readTenantWorkspaceIgnorePatterns(dir);
    expect(res.mtimeMs).toBeTypeOf('number');
    expect(res.patterns).toEqual([
      `${dir}/workspace/build/**`,
      `${dir}/workspace/*.iso`,
    ]);
  });
});
