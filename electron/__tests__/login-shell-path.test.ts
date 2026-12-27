import { delimiter } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  applyLoginShellPath,
  clearLoginShellPathCacheForTests,
  resolveLoginShellPath,
} from '../infra/login-shell-path.js';

describe('resolveLoginShellPath', () => {
  it('extracts login shell PATH between markers, deduplicates, and appends fallback dirs', async () => {
    clearLoginShellPathCacheForTests();
    const resolved = await resolveLoginShellPath({
      platform: 'darwin',
      home: '/Users/tester',
      basePath: '/usr/bin:/bin',
      execShell: async () => 'Welcome banner\n__XOPC_LOGIN_PATH__/opt/homebrew/bin:/Users/tester/.local/bin:/usr/bin__XOPC_LOGIN_PATH__\n',
    });

    const parts = resolved.split(delimiter);
    expect(parts[0]).toBe('/opt/homebrew/bin');
    expect(parts[1]).toBe('/Users/tester/.local/bin');
    expect(parts).toContain('/usr/bin');
    expect(parts).toContain('/Users/tester/.cargo/bin');
    // Deduplicated
    expect(parts.filter((p) => p === '/usr/bin')).toHaveLength(1);
  });

  it('falls back gracefully to basePath + well-known dirs when login shell execution fails', async () => {
    const resolved = await resolveLoginShellPath({
      platform: 'darwin',
      home: '/Users/tester',
      basePath: '/usr/bin:/bin',
      execShell: async () => {
        throw new Error('shell timed out');
      },
    });
    const parts = resolved.split(delimiter);
    expect(parts).toContain('/usr/bin');
    expect(parts).toContain('/opt/homebrew/bin');
    expect(parts).toContain('/Users/tester/.local/bin');
  });

  it('applies resolved PATH without mutating original env object', () => {
    const orig: NodeJS.ProcessEnv = { HOME: '/Users/tester', PATH: '/usr/bin' };
    const next = applyLoginShellPath(orig, '/opt/homebrew/bin:/usr/bin');
    expect(next.PATH).toBe('/opt/homebrew/bin:/usr/bin');
    expect(orig.PATH).toBe('/usr/bin');
  });
});
