import assert from 'node:assert/strict';

import { ComposioSessionsAdapter } from '../../src/connectors/composio-sessions.ts';

let reads = 0;
ComposioSessionsAdapter.prototype.createSession = async function (context) {
  assert.deepEqual(context.connectedAccounts, { gmail: ['fixture-mail'] });
  return {
    async search({ query }) {
      assert.equal(query, 'GMAIL_FETCH_MESSAGE_BY_THREAD_ID');
      return {
        toolSchemas: { [query]: { inputSchema: { type: 'object', properties: { thread_id: { type: 'string' } } } } },
      };
    },
    async execute(slug, args, options) {
      assert.equal(slug, 'GMAIL_FETCH_MESSAGE_BY_THREAD_ID');
      assert.deepEqual(args, { thread_id: 'fixture01' });
      assert.equal(options.account, 'fixture-mail');
      const ids = ++reads === 1 ? ['first'] : ['first', 'second'];
      return {
        data: { id: 'fixture01', messages: ids.map((id) => ({ id, threadId: 'fixture01', snippet: 'fixture' })) },
      };
    },
  };
};

if (process.env.XOPC_EVENT_FIXTURE_TOKEN === 'fixture-only') {
  const local = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return local(input, init);
    if (url.hostname === 'gmail.googleapis.com') {
      if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'test@example.org' });
      if (url.pathname.endsWith('/threads/fixture01')) return Response.json({ id: 'fixture01', messages: [] });
    }
    throw new Error('Unexpected external migration request');
  };
}
