import type { UserTurnDocument } from '@xopcai/gateway-contract';

import type { UserTurnAttachment } from '../../gateway/user-turn-input.js';
import type { AgentSourceContext } from '../source-context/types.js';

export type SteerExternalTurnOptions = {
  attachments?: UserTurnAttachment[];
  sourceContexts?: AgentSourceContext[];
  clientMessageId?: string;
  userTurnDocument?: UserTurnDocument;
  onHandled?: () => void;
};

type ActiveExternalRun = {
  runId: string;
  stop: AbortController;
  finished: Promise<void>;
  steer: (content: string, options?: SteerExternalTurnOptions) => Promise<boolean>;
};

export const activeRuns = new Map<string, ActiveExternalRun>();

export function hasActiveExternalTurn(conversationId: string): boolean {
  return activeRuns.has(conversationId);
}
