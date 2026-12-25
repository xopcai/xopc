import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';
import { z } from 'zod';

import { resolveExtensionsDir, resolveExtensionsLockPath } from '../../config/paths.js';
import { verifiedEventSourceGrant } from '../event-source-grant.js';
import { computeExtensionDirectoryIntegrity } from '../lockfile.js';

it('resumes the same verified installation but isolates config changes, reinstall and modified files', () => {
  const root = mkdtempSync(join(tmpdir(), 'source-grant-'));
  vi.stubEnv('XOPC_STATE_DIR', root);
  try {
    const dir = join(resolveExtensionsDir(), 'ci');
    expect(dir.startsWith(root + '/')).toBe(true);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'index.js');
    writeFileSync(file, 'export default {}');
    const installedIntegrity = computeExtensionDirectoryIntegrity(dir);
    const lock = (installedAt: string) =>
      writeFileSync(
        resolveExtensionsLockPath(),
        JSON.stringify({ extensions: { ci: { installedAt, installedIntegrity } } }),
      );
    const source = { id: 'build', type: 'build.complete', version: 1, schema: z.object({}), watch: vi.fn() };
    const grant = (account = 'a') => verifiedEventSourceGrant('ci', dir, { account }, source);
    expect(grant()).toBeUndefined();
    lock('2026-12-16');
    const first = grant();
    expect(first).toBeTruthy();
    expect(grant()).toBe(first);
    expect(grant('b')).not.toBe(first);
    lock('2026-12-17');
    expect(grant()).not.toBe(first);
    writeFileSync(file, 'export default 2');
    expect(grant()).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
