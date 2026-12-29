import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  buildMinimalCloudCellPackageJson,
  CLOUD_CELL_RUNTIME_DEPENDENCIES,
} from '../prepare-cloud-cell-runtime.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

describe('prepare-cloud-cell-runtime', () => {
  it('builds a minimal package.json with only true external Cloud Cell dependencies', () => {
    const rootPkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
    const minimal = buildMinimalCloudCellPackageJson(rootPkg, repoRoot);

    expect(minimal.name).toBe(rootPkg.name);
    expect(minimal.version).toBe(rootPkg.version);
    expect(minimal.type).toBe('module');
    expect(minimal.bin).toEqual({ xopc: './dist/gateway/server/index.js' });
    expect(Object.keys(minimal.dependencies).sort()).toEqual(
      [...CLOUD_CELL_RUNTIME_DEPENDENCIES].sort(),
    );
    expect(minimal.dependencies).not.toHaveProperty('electron');
    expect(minimal.dependencies).not.toHaveProperty('grammy');
    expect(minimal.dependencies).not.toHaveProperty('openai');
    expect(minimal.dependencies).not.toHaveProperty('@composio/core');
    expect(minimal.dependencies).not.toHaveProperty('@dicebear/collection');
    expect(minimal).not.toHaveProperty('devDependencies');
    expect(minimal).not.toHaveProperty('peerDependencies');
  });
});
