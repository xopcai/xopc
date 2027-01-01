import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { isMetadataSearch, searchMetadata } from '../connectors/search-metadata.js';

/** Apply today's list policy when replaying older tool results without rewriting the transcript. */
export function projectConnectorSearchHistory(message: AgentMessage): AgentMessage {
  if (message.role !== 'toolResult' || typeof message.toolName !== 'string') return message;
  const action = message.toolName.split('__').pop()!.toUpperCase();
  if (!isMetadataSearch(action)) return message;
  const content: unknown = message.content;
  const source = typeof content === 'string' ? content : message.content?.[0]?.type === 'text' ? message.content[0].text : undefined;
  const unavailable = 'Previous connector search result unavailable.';
  if (typeof source !== 'string') return { ...message, content: [{ type: 'text', text: unavailable }], details: {} };
  let text: string;
  try {
    const envelope = JSON.parse(source);
    if (envelope && typeof envelope === 'object' && 'result' in envelope) {
      text = JSON.stringify({ account: envelope.account, result: searchMetadata(action, envelope.result) });
    } else if (['connection_required', 'account_selection_required', 'confirmation_required', 'needs_connection'].includes(envelope?.status)) {
      return { ...message, content: [{ type: 'text', text: source }], details: {} };
    } else if (envelope?.status === 'connector_quota_exceeded') {
      text = JSON.stringify({ status: envelope.status, retryable: false });
    } else {
      text = JSON.stringify(searchMetadata(action, envelope));
    }
  } catch {
    // A truncated response can still contain a partial message body.
    text = unavailable;
  }
  return { ...message, content: [{ type: 'text', text }], details: {} };
}
