import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  assertExecutionEnvironmentAvailable,
  classifyExecutionEnvironmentFsError,
  ExecutionEnvironmentUnavailableError,
} from '../availability.js';
import type { ExecutionEnvironment } from '../types.js';

function makeEnvironment(overrides: Partial<ExecutionEnvironment> = {}): ExecutionEnvironment {
  return {
    id: 'env-1',
    projectId: 'proj-1',
    kind: 'local_checkout',
    ownership: 'registered',
    status: 'ready',
    rootPath: '/tmp/nonexistent',
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('assertExecutionEnvironmentAvailable', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-env-availability-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('returns the canonical realpath for a ready directory', async () => {
    const dir = join(root, 'workspace');
    mkdirSync(dir, { recursive: true });

    const resolved = await assertExecutionEnvironmentAvailable(makeEnvironment({ rootPath: dir }));

    expect(resolved).toBe(realpathSync(dir));
  });

  it('throws a typed missing error with ENOENT when the root does not exist', async () => {
    const missing = join(root, 'deleted-project');

    await expect(assertExecutionEnvironmentAvailable(makeEnvironment({ rootPath: missing }))).rejects.toSatisfy(
      (err: unknown) => {
        expect(err).toBeInstanceOf(ExecutionEnvironmentUnavailableError);
        const typed = err as ExecutionEnvironmentUnavailableError;
        expect(typed.reason).toBe('missing');
        expect(typed.errnoCode).toBe('ENOENT');
        expect(typed.environmentId).toBe('env-1');
        expect(typed.projectId).toBe('proj-1');
        expect(typed.kind).toBe('local_checkout');
        expect(typed.rootPath).toBe(missing);
        expect(typed.message).toBe(`Execution environment root is unavailable: ${missing} (ENOENT)`);
        return true;
      },
    );
  });

  it('throws not_directory when the root points to a regular file', async () => {
    const filePath = join(root, 'file.txt');
    writeFileSync(filePath, 'not a dir');

    await expect(assertExecutionEnvironmentAvailable(makeEnvironment({ rootPath: filePath }))).rejects.toMatchObject({
      name: 'ExecutionEnvironmentUnavailableError',
      reason: 'not_directory',
      message: `Execution environment root is unavailable: ${filePath} (not a directory)`,
    });
  });

  it('throws not_ready when the environment status is not ready', async () => {
    const dir = join(root, 'workspace');
    mkdirSync(dir, { recursive: true });

    await expect(
      assertExecutionEnvironmentAvailable(makeEnvironment({ rootPath: dir, status: 'degraded' })),
    ).rejects.toMatchObject({
      name: 'ExecutionEnvironmentUnavailableError',
      reason: 'not_ready',
      status: 'degraded',
      message: 'Execution environment env-1 is degraded',
    });
  });

  it('classifies filesystem permission errors cleanly', () => {
    expect(classifyExecutionEnvironmentFsError(Object.assign(new Error('denied'), { code: 'EACCES' }))).toEqual({
      reason: 'permission_denied',
      errnoCode: 'EACCES',
    });
    expect(classifyExecutionEnvironmentFsError(Object.assign(new Error('denied'), { code: 'EPERM' }))).toEqual({
      reason: 'permission_denied',
      errnoCode: 'EPERM',
    });
    expect(classifyExecutionEnvironmentFsError(Object.assign(new Error('not dir'), { code: 'ENOTDIR' }))).toEqual({
      reason: 'not_directory',
      errnoCode: 'ENOTDIR',
    });
  });
});
