import { realpath, stat } from 'node:fs/promises';

import type {
  ExecutionEnvironment,
  ExecutionEnvironmentKind,
  ExecutionEnvironmentStatus,
} from './types.js';

export type ExecutionEnvironmentUnavailableReason =
  | 'missing'
  | 'not_directory'
  | 'permission_denied'
  | 'not_ready'
  | 'io_error';

export class ExecutionEnvironmentUnavailableError extends Error {
  readonly environmentId: string;
  readonly projectId?: string;
  readonly kind: ExecutionEnvironmentKind;
  readonly rootPath: string;
  readonly status: ExecutionEnvironmentStatus;
  readonly reason: ExecutionEnvironmentUnavailableReason;
  readonly errnoCode?: string;

  constructor(input: {
    environment: Pick<ExecutionEnvironment, 'id' | 'projectId' | 'kind' | 'rootPath' | 'status'>;
    reason: ExecutionEnvironmentUnavailableReason;
    errnoCode?: string;
    message?: string;
    cause?: unknown;
  }) {
    const detail = input.errnoCode
      ? ` (${input.errnoCode})`
      : input.reason === 'not_directory'
        ? ' (not a directory)'
        : '';
    const message = input.message ?? (
      input.reason === 'not_ready'
        ? `Execution environment ${input.environment.id} is ${input.environment.status}`
        : `Execution environment root is unavailable: ${input.environment.rootPath}${detail}`
    );
    super(message, input.cause === undefined ? undefined : { cause: input.cause });
    this.name = 'ExecutionEnvironmentUnavailableError';
    this.environmentId = input.environment.id;
    this.projectId = input.environment.projectId;
    this.kind = input.environment.kind;
    this.rootPath = input.environment.rootPath;
    this.status = input.environment.status;
    this.reason = input.reason;
    this.errnoCode = input.errnoCode;
  }
}

export function classifyExecutionEnvironmentFsError(
  error: unknown,
): { reason: ExecutionEnvironmentUnavailableReason; errnoCode?: string } {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined;
  if (code === 'ENOENT') return { reason: 'missing', errnoCode: code };
  if (code === 'ENOTDIR') return { reason: 'not_directory', errnoCode: code };
  if (code === 'EACCES' || code === 'EPERM') return { reason: 'permission_denied', errnoCode: code };
  return { reason: 'io_error', errnoCode: code };
}

/**
 * Verify that a bound execution environment is ready and its root exists as an
 * accessible directory. Fails closed without recreating missing directories.
 */
export async function assertExecutionEnvironmentAvailable(
  environment: ExecutionEnvironment,
): Promise<string> {
  if (environment.status !== 'ready') {
    throw new ExecutionEnvironmentUnavailableError({
      environment,
      reason: 'not_ready',
    });
  }
  try {
    const entry = await stat(environment.rootPath);
    if (!entry.isDirectory()) {
      throw new ExecutionEnvironmentUnavailableError({
        environment,
        reason: 'not_directory',
      });
    }
    return await realpath(environment.rootPath);
  } catch (error) {
    if (error instanceof ExecutionEnvironmentUnavailableError) throw error;
    const { reason, errnoCode } = classifyExecutionEnvironmentFsError(error);
    throw new ExecutionEnvironmentUnavailableError({
      environment,
      reason,
      errnoCode,
      cause: error,
    });
  }
}
