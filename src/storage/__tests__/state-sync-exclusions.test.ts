import { describe, expect, it } from 'vitest';

import {
  buildResticExcludeFileContent,
  buildResticExcludePatterns,
  CLOUD_CELL_STATE_INITIALIZED_MARKER,
  CLOUD_STATE_SYNC_EXTRA_EXCLUDES,
  STATE_OMIT_ONLINE_TOP_LEVEL_DIRS,
  STATE_OMIT_TOP_LEVEL_DIRS,
  STATE_OMIT_TOP_LEVEL_FILES,
} from '../state-sync-exclusions.js';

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
    expect(patterns.has(`${stateDir}/extensions/*/node_modules`)).toBe(true);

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
});
