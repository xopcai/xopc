import { expect, it } from 'vitest';

import { searchMetadata } from '../search-metadata.js';

it.each([
  ['GOOGLEDRIVE_FIND_FILE', { files: [{ id: 'keep', permissions: ['secret'], description: 'secret', thumbnailLink: 'secret' }] }],
  ['GOOGLECALENDAR_EVENTS_LIST', { items: [{ id: 'keep', attendees: ['secret'], location: 'secret', start: { dateTime: 'keep', extra: 'secret' }, hangoutLink: 'secret', description: 'secret' }] }],
  ['SLACK_SEARCH_MESSAGES', { messages: { matches: [{ ts: 'keep', text: 'secret', previous: { text: 'secret' }, channel: { id: 'keep', name: 'secret' }, permalink: 'secret' }] } }],
  ['SLACK_SEARCH_ALL', { files: { matches: [{ id: 'keep', url_private: 'secret', preview: 'secret' }] } }],
] as const)('filters nested and extra fields in %s', (slug, data) => {
  const result = searchMetadata(slug, { data, log: 'secret' });
  expect(JSON.stringify(result)).toContain('keep');
  expect(JSON.stringify(result)).not.toContain('secret');
  expect(searchMetadata(slug, result)).toEqual(result);
  expect(searchMetadata(slug, { data: { unknown: 'secret' } })).toMatchObject({ successful: false });
});

it('retains empty lists and does not affect explicit detail actions', () => {
  expect(searchMetadata('GOOGLECALENDAR_FIND_EVENT', { data: { items: [] } })).toEqual({ data: { items: [] } });
  const detail = { data: { text: 'detail' } };
  expect(searchMetadata('SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION', detail)).toBe(detail);
});
