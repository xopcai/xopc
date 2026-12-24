export { EphemeralSideChatManager, SideChatError, parseThinkingLevel } from './manager.js';
export type {
  EphemeralSideChatManagerOptions,
  SideChatExecutionSnapshot,
  SideChatExternalBindingState,
  SideChatPromotionSnapshot,
} from './manager.js';
export {
  isSideChatAgentAvailable,
  normalizeSideChatAgentId,
  normalizeSideChatServiceTier,
  resolveBuiltInSideChatModelRef,
  resolveSideChatConfigForAgent,
  resolveSideChatDefaultAgentId,
  resolveSideChatDefaultModelRef,
  resolveSideChatDefaultThinkingLevel,
} from './defaults.js';
export { validateSideChatSelections } from './context-snapshot.js';
export { SideChatRunService } from './run-service.js';
export { SideChatPromotionService } from './promotion-service.js';
export type { SideChatPromotionResult, SideChatPromotionServiceOptions } from './promotion-service.js';
export { MAX_SIDE_CHAT_PENDING_FOLLOW_UPS } from './types.js';
export type {
  CreateSideChatInput,
  SideChatConfig,
  SideChatContextSnapshot,
  SideChatPendingFollowUp,
  SideChatPendingFollowUpAttachment,
  SideChatSelection,
  SideChatStatus,
  SideChatView,
} from './types.js';
