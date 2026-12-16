import type { AgentMessage } from '@earendil-works/pi-agent-core';

/** Keep a bounded suffix of whole turns. Never begin with a dangling tool result. */
export function eventParentHistory(messages: AgentMessage[]): AgentMessage[] {
  let bytes = 0;
  let start = messages.length;
  for (let i = messages.length - 1; i >= 0 && messages.length - i <= 48; i--) {
    bytes += Buffer.byteLength(JSON.stringify(messages[i]));
    if (bytes > 65536) break;
    if (messages[i].role === 'user') start = i;
  }
  return structuredClone(messages.slice(start));
}
