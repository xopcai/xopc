/** Error indicating rollback failed before mutating the native external thread (safe to retry without resetting). */
export class ExternalRollbackNotAppliedError extends Error {
  readonly rollbackApplied = false as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ExternalRollbackNotAppliedError';
  }
}

export function isExternalRollbackNotAppliedError(error: unknown): boolean {
  return error instanceof ExternalRollbackNotAppliedError
    || (typeof error === 'object'
      && error !== null
      && (error as { rollbackApplied?: unknown }).rollbackApplied === false);
}
