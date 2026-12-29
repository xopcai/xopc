import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ensureExtensionProdDependencies, needsExtensionProdDependencies } from '../install.js';

const tempDirs: string[] = [];

function createTempExtDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-ext-heal-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('ensureExtensionProdDependencies', () => {
  it('skips when package.json is absent or declares no dependencies', async () => {
    const installer = vi.fn(async () => ({ ok: true as const }));

    const noPkg = createTempExtDir();
    await expect(ensureExtensionProdDependencies(noPkg, { installer })).resolves.toEqual({
      ok: true,
      installed: false,
    });

    const emptyDeps = createTempExtDir();
    writeFileSync(join(emptyDeps, 'package.json'), JSON.stringify({ name: 'demo', dependencies: {} }));
    await expect(ensureExtensionProdDependencies(emptyDeps, { installer })).resolves.toEqual({
      ok: true,
      installed: false,
    });

    expect(installer).not.toHaveBeenCalled();
  });

  it('skips when node_modules already exists', async () => {
    const installer = vi.fn(async () => ({ ok: true as const }));
    const extDir = createTempExtDir();
    writeFileSync(join(extDir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { zod: '3.24.0' } }));
    mkdirSync(join(extDir, 'node_modules'), { recursive: true });

    await expect(ensureExtensionProdDependencies(extDir, { installer })).resolves.toEqual({
      ok: true,
      installed: false,
    });
    expect(installer).not.toHaveBeenCalled();
  });

  it('reinstalls dependencies when package.json declares dependencies and node_modules is missing', async () => {
    const installer = vi.fn(async () => ({ ok: true as const }));
    const extDir = createTempExtDir();
    writeFileSync(join(extDir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { zod: '3.24.0' } }));

    await expect(ensureExtensionProdDependencies(extDir, { installer, timeoutMs: 45_000 })).resolves.toEqual({
      ok: true,
      installed: true,
    });
    expect(installer).toHaveBeenCalledWith(extDir, { timeoutMs: 45_000 });
  });

  it('surfaces installer failures cleanly without throwing', async () => {
    const installer = vi.fn(async () => ({ ok: false as const, error: 'registry unreachable' }));
    const extDir = createTempExtDir();
    writeFileSync(join(extDir, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { zod: '3.24.0' } }));

    await expect(ensureExtensionProdDependencies(extDir, { installer })).resolves.toEqual({
      ok: false,
      error: 'registry unreachable',
    });
  });

  it('detects when production dependencies need restoration without invoking installer', () => {
    const empty = createTempExtDir();
    expect(needsExtensionProdDependencies(empty)).toBe(false);

    const missingModules = createTempExtDir();
    writeFileSync(join(missingModules, 'package.json'), JSON.stringify({ name: 'demo', dependencies: { zod: '3.24.0' } }));
    expect(needsExtensionProdDependencies(missingModules)).toBe(true);

    mkdirSync(join(missingModules, 'node_modules'), { recursive: true });
    expect(needsExtensionProdDependencies(missingModules)).toBe(false);
  });
});
