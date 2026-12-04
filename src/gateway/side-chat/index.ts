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
export type {
  CreateSideChatInput,
  SideChatConfig,
  SideChatContextSnapshot,
  SideChatSelection,
  SideChatStatus,
  SideChatView,
} from './types.js';
