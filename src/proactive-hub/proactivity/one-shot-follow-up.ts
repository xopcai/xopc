/**
 * Personal Agent One-Shot Conditional Follow-Up engine (`proactive_attention_threads`, `follow_up_mode = 'one_shot'`).
 * Decomposed into cohesive sub-modules under `./one-shot/`.
 */
export { hasCoveringOneShotFollowUp, isActionableOneShotWait } from './one-shot-coverage.js';
export {
  acknowledgeWorkbenchFollowUp,
  buildOneShotContractKey,
  formatOneShotReminderText,
  getOneShotFollowUpDto,
  listTaskOneShotFollowUps,
  listUnreadWorkbenchFollowUps,
  OneShotFollowUpConflictError,
  OneShotFollowUpValidationError,
  oneShotWakeupKey,
  waitSummaryText,
} from './one-shot/queries.js';
export {
  createOrReuseOneShotFollowUp,
  stopOneShotFollowUp,
  type CreateOneShotFollowUpInput,
  type CreateOneShotFollowUpResult,
} from './one-shot/mutations.js';
export {
  evaluateOneShotWakeups,
  publishOneShotOutreach,
  reconcileOneShotForTaskEvent,
  type OneShotStateChange,
} from './one-shot/runtime.js';
