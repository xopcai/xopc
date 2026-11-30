export const TASK_MAIN_UPDATE_MAX_ATTEMPTS = 20;
export const TASK_MAIN_UPDATE_NON_RATE_LIMIT_MAX_ATTEMPTS = 3;

export class TaskMainUpdateExhaustedError extends Error {
  constructor() {
    super('Task update retry limit reached');
    this.name = 'TaskMainUpdateExhaustedError';
  }
}

export class TaskMainUpdateNonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaskMainUpdateNonRetryableError';
  }
}

const RATE_LIMIT_ERROR_RE = /\b429\b|rate[_ -]?limit|platform_token_limit_exceeded/i;
const NON_RETRYABLE_ERROR_RE = /Historical source citations could not be verified|Memory save claim has no verified receipt|Assistant did not produce a visible reply|Assistant response was truncated before completion|Agent execution policy stopped before completion|provider_usage_scope_denied|Use a Project chat to run this/i;

export function isTaskMainUpdateRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return RATE_LIMIT_ERROR_RE.test(message);
}

export function isTaskMainUpdateNonRetryableError(error: unknown): boolean {
  if (error instanceof TaskMainUpdateExhaustedError || error instanceof TaskMainUpdateNonRetryableError) return true;
  if (!error) return false;
  const message = error instanceof Error ? error.message : String(error);
  return NON_RETRYABLE_ERROR_RE.test(message);
}

export function taskMainUpdateRetryDelay(error: unknown, failures: number): number {
  const rateLimited = isTaskMainUpdateRateLimitError(error);
  const baseMs = rateLimited ? 30_000 : 1_000;
  const capMs = rateLimited ? 15 * 60_000 : 60_000;
  return Math.min(capMs, baseMs * 2 ** Math.max(0, failures - 1));
}
