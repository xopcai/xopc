// Only imported by the isolated Gateway test. No external transport is permitted.
import { existsSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.env.XOPC_EVENT_REVIEW_TEST !== '1') throw new Error('Fixture only');
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input);
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return original(input, init);
  const updated = existsSync(join(process.env.XOPC_STATE_DIR, 'next-head'));
  const base = 'b'.repeat(40),
    head = (updated ? 'c' : 'a').repeat(40);
  const files = [
    { filename: 'queue.ts', status: 'modified', patch: '@@ -0,0 +1 @@\n+return 1', additions: 1, deletions: 0 },
  ];
  if (url.hostname === 'slack.com' && url.pathname === '/api/auth.test')
    return Response.json({ ok: true, team_id: 'T1', team: 'Demo', user_id: 'UBOT', bot_id: 'B1' });
  if (url.hostname === 'api.github.com') {
    const path = join(process.env.XOPC_STATE_DIR, 'reply-log');
    if (url.pathname === '/repos/test/repo/pulls/418/comments/91/replies' && init?.method === 'POST') {
      if (init.headers.authorization !== 'Bearer isolated-writer') throw new Error('Wrong token');
      const { body } = JSON.parse(init.body);
      appendFileSync(path, JSON.stringify({ body }) + '\n');
      if (process.env.XOPC_EVENT_REPLY_TEST === 'crash') process.exit(77);
      if (process.env.XOPC_EVENT_REPLY_TEST === 'lost') throw new Error('Connection lost after commit');
      return Response.json(
        {
          id: 92,
          body,
          in_reply_to_id: 91,
          user: { login: 'demo' },
          pull_request_url: 'https://api.github.com/repos/test/repo/pulls/418',
        },
        { status: 201 },
      );
    }
    const replies = existsSync(path)
      ? [
          {
            id: 'reply',
            fullDatabaseId: '92',
            body: JSON.parse(readFileSync(path, 'utf8').trim()).body,
            viewerDidAuthor: true,
            replyTo: { id: 'R9' },
            updatedAt: '2026-12-17T10:00:00Z',
          },
        ]
      : [];

    if (url.pathname === '/graphql' && JSON.parse(init.body).query.startsWith('query Follow(')) {
      const pageInfo = { hasNextPage: false };
      return Response.json({
        data: {
          viewer: { login: 'demo' },
          repository: {
            databaseId: 81,
            nameWithOwner: 'test/repo',
            pullRequest: {
              headRefOid: head,
              baseRefOid: base,
              state: 'OPEN',
              reviewThreads: {
                pageInfo,
                nodes: updated
                  ? [
                      {
                        id: 'T7',
                        isResolved: false,
                        comments: {
                          pageInfo,
                          nodes: [
                            {
                              id: 'R9',
                              fullDatabaseId: '91',
                              body: 'What about the queue?',
                              viewerDidAuthor: false,
                              replyTo: null,
                              updatedAt: '2026-12-16T10:00:00Z',
                            },
                            ...replies,
                          ],
                        },
                      },
                    ]
                  : [],
              },
            },
          },
        },
      });
    }
    if (!init?.method || init.method === 'GET') {
      if (url.pathname.includes('/compare/'))
        return Response.json({
          status: 'ahead',
          merge_base_commit: { sha: url.pathname.split('/').pop().split('...')[0] },
          files,
        });
      if (url.pathname.endsWith('/files')) return Response.json(files);
      if (url.pathname.endsWith('/pulls/418'))
        return Response.json({ head: { sha: head }, base: { sha: base }, changed_files: 1 });
    }
  }
  throw new Error('Unexpected external request in replay');
};
