import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { expect, it } from 'vitest';

import { buildSessionContextForLlm } from '../session-context-for-llm.js';
import { storedRowsToFileEntries } from '../stored-rows-to-file-entries.js';

it('keeps legacy Gmail results out of both provider projections without changing stored rows', () => {
  const name = 'gmail_local_owner__GMAIL_FETCH_EMAILS';
  const data = { messages: [{ messageId: 'retained-id', messageText: 'private-text', preview: { body: 'private-preview' } }] };
  const rows = [
    { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name, arguments: {} }] },
    { role: 'toolResult', toolName: name, toolCallId: 'a', details: { raw: 'private-result' },
      content: [{ type: 'text', text: JSON.stringify({ result: { data } }) }] },
  ] as AgentMessage[];
  for (const messages of [buildSessionContextForLlm(rows), storedRowsToFileEntries({ transcriptId: 'test', cwd: '/', rows })]) {
    expect(JSON.stringify(messages)).toContain('retained-id');
    expect(JSON.stringify(messages)).not.toContain('private-');
  }
  expect(JSON.stringify(rows)).toContain('private-text');
});

it.each([
  ['GOOGLEDRIVE_FIND_FILE', { files: [{ id: 'retained-id', description: 'private-description' }] }],
  ['GOOGLECALENDAR_FIND_EVENT', { items: [{ id: 'retained-id', attendees: ['private-address'] }] }],
  ['SLACK_SEARCH_ALL', { messages: { matches: [{ ts: 'retained-id', text: 'private-message' }] } }],
] as const)('filters unwrapped and truncated %s history', (name, data) => {
  for (const text of [JSON.stringify(data), 'private-partial']) {
    const rows = [
      { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name, arguments: {} }] },
      { role: 'toolResult', toolName: name, toolCallId: 'a', details: { raw: 'private-result' },
        content: [{ type: 'text', text }, { type: 'text', text: 'private-block' }] },
    ] as AgentMessage[];
    for (const messages of [buildSessionContextForLlm(rows), storedRowsToFileEntries({ transcriptId: 'test', cwd: '/', rows })]) {
      expect(JSON.stringify(messages)).not.toContain('private-');
      if (text.startsWith('{')) expect(JSON.stringify(messages)).toContain('retained-id');
    }
  }
});
