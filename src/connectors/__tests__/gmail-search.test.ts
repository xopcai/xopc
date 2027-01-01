import { expect, it } from 'vitest';

import { gmailSearchMetadata } from '../gmail-search.js';

it('only passes expected scalar metadata, pagination and labels through Gmail search', () => {
  const secret = 'sensitive message';
  const message = {
    subject: 'Invoice', messageId: 'id', threadId: 'thread', labelIds: ['UNREAD', { body: secret }],
    messageTimestamp: '2027-01-01', messageText: secret, preview: { body: secret }, snippet: secret,
    sender: { text: secret }, payload: { parts: [{ data: secret }] }, attachmentList: [{ data: secret }],
  };
  expect(gmailSearchMetadata({ successful: true, raw: secret, data: {
    messages: [message], nextPageToken: 'next', resultSizeEstimate: 3, preview: secret,
  } })).toEqual({ successful: true, data: {
    messages: [{ subject: 'Invoice', messageId: 'id', threadId: 'thread', labelIds: ['UNREAD'],
      messageTimestamp: '2027-01-01', attachmentCount: 1 }],
    nextPageToken: 'next', resultSizeEstimate: 3,
  } });
});

it('does not echo unexpected envelopes or provider errors', () => {
  for (const result of ['sensitive', { data: { body: 'sensitive' } }, { error: 'sensitive', data: { messages: [] } }]) {
    const safe = gmailSearchMetadata(result);
    expect(safe.successful).toBe(false);
    expect(JSON.stringify(safe)).not.toContain('sensitive');
  }
  expect(gmailSearchMetadata({ data: { messages: [] } })).toEqual({ data: { messages: [] } });
});
