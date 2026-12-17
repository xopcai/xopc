import { z } from 'zod';

import { excerpt, identifier, list, object, type PollDefinition, type SnapshotItem } from './contracts.js';

const pull = { id: 'GITHUB_GET_A_PULL_REQUEST', fields: ['owner', 'repo', 'pull_number'] };
const comments = { id: 'GITHUB_LIST_REVIEW_COMMENTS_ON_A_PULL_REQUEST', fields: [...pull.fields, 'page', 'per_page'] };
export const github: PollDefinition = {
  id: 'github.pull',
  type: 'pull_request.changed',
  version: 1,
  toolkit: 'github',
  example: { url: 'https://github.com/acme/payments/pull/418', changes: ['head', 'review_comment'] },
  normalize(input) {
    const { url, changes } = z
      .strictObject({
        url: z.string().regex(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/[1-9]\d{0,9}\/?$/i),
        changes: z
          .array(z.enum(['head', 'review_comment']))
          .min(1)
          .max(2)
          .default(['head', 'review_comment']),
      })
      .parse(input);
    const resource = url.toLowerCase().replace(/\/$/, '');
    if (new URL(resource).href !== resource) throw new Error('Invalid PR URL');
    return { resource, scope: { url: resource, changes: [...new Set(changes)].sort() } };
  },
  actions: (scope) => (scope.changes.includes('review_comment') ? [pull, comments] : [pull]),
  async read(scope, call) {
    const [, owner, repo, , number] = new URL(String(scope.url)).pathname.split('/');
    const args = { owner, repo, pull_number: Number(number) };
    const pr = object(await call(pull, args));
    const base = object(object(pr.base).repo);
    if (pr.number !== args.pull_number || String(base.full_name).toLowerCase() !== owner + '/' + repo)
      throw new Error('Unexpected GitHub pull request');
    const identity = identifier(base.id) + '#' + number;
    const items: SnapshotItem[] = [];
    if (scope.changes.includes('head')) {
      const sha = z
        .string()
        .regex(/^[a-f0-9]{40,64}$/i)
        .parse(object(pr.head).sha);
      items.push({ id: 'head', version: sha, text: excerpt(pr.title) });
    }
    if (scope.changes.includes('review_comment')) {
      for (let page = 1; page <= 5; page++) {
        const result = await call(comments, { ...args, per_page: 100, page });
        const rows = list(
          Array.isArray(result) ? result : (object(result).comments ?? object(result).items ?? object(result).data),
        );
        for (const row of rows) {
          const expected = 'https://api.github.com/repos/' + owner + '/' + repo + '/pulls/' + number;
          if (String(row.pull_request_url).toLowerCase() !== expected) throw new Error('Unexpected comment scope');
          const version = identifier(row.updated_at ?? row.created_at);
          items.push({
            id: 'comment:' + identifier(row.id),
            version,
            text: excerpt(row.body),
            partial: typeof row.body !== 'string' || row.body.length > 3000,
          });
        }
        if (rows.length < 100) break;
        if (page === 5) throw new Error('GitHub page limit');
      }
    }
    return { identity, items };
  },
};
