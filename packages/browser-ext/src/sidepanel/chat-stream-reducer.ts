import {
  finalizeAgentStreamBlocks,
  reduceAgentStreamBlocks,
} from '@xopcai/gateway-contract';

import type { BrowserChatMessage } from './chat-message-model';

export type BrowserRunEvent = {
  event: string;
  payload: Record<string, unknown>;
  runId: string;
  timestamp: number;
};

export function createStreamingMessage(runId: string, timestamp = Date.now()): BrowserChatMessage {
  return { id: `stream:${runId}`, role: 'assistant', blocks: [], timestamp };
}

export function reduceRunEvent(
  current: BrowserChatMessage | undefined,
  input: BrowserRunEvent,
): BrowserChatMessage {
  const message = current ?? createStreamingMessage(input.runId, input.timestamp);
  return {
    ...message,
    blocks: reduceAgentStreamBlocks(message.blocks, input),
  };
}

export function finalizeStreamingMessage(message: BrowserChatMessage, failed = false): BrowserChatMessage {
  return {
    ...message,
    blocks: finalizeAgentStreamBlocks(message.blocks, failed),
  };
}
