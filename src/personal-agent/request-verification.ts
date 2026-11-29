import { createHash } from 'node:crypto';

import { findPersonalRequestStoredResult, personalRequestForTask } from './request-repository.js';
import { PersonalRequestResultSchema } from './request-result.js';

/** Bind acceptance to the exact structured result that will be delivered. */
export function personalRequestReviewSnapshot(taskId: string, runId: string) {
  const request = personalRequestForTask(taskId);
  if (!request) return undefined;
  const stored = findPersonalRequestStoredResult(request.requestId);
  const result = stored.result_json && stored.result_run_id === runId
    ? PersonalRequestResultSchema.safeParse(JSON.parse(stored.result_json))
    : undefined;
  const content = result?.success ? JSON.stringify(result.data) : undefined;
  return {
    content,
    hash: content ? createHash('sha256').update(content).digest('hex') : undefined,
    complete: Boolean(
      result?.success
      && !result.data.coverage?.partial
      && (!['composio-gmail', 'composio-outlook'].includes(request.connectorId) || result.data.coverage),
    ),
  };
}
