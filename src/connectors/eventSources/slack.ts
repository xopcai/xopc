import { z } from 'zod';

import { excerpt, identifier, list, object, type PollDefinition, type SnapshotItem } from './contracts.js';

const channelId = z.string().regex(/^[CGD][A-Z0-9]{2,30}$/);
const ts = z.string().regex(/^\d{1,14}\.\d{6}$/);

export function slack(thread: boolean): PollDefinition {
  const action = thread
    ? { id: 'SLACK_FETCH_MESSAGE_THREAD_FROM_A_CONVERSATION', fields: ['channel', 'ts', 'cursor', 'limit', 'oldest'] }
    : { id: 'SLACK_FETCH_CONVERSATION_HISTORY', fields: ['channel', 'cursor', 'limit', 'oldest'] };
  return {
    id: thread ? 'slack.thread' : 'slack.channel',
    type: 'message.created',
    version: 1,
    toolkit: 'slack',
    example: { channelId: 'C12345678', ...(thread ? { threadTs: '1700000000.123456' } : {}) },
    managedChannel: thread
      ? undefined
      : (scope) => (/^[CG]/.test(String(scope.channelId)) ? String(scope.channelId) : undefined),
    normalize(input) {
      const scope = thread
        ? z.strictObject({ channelId, threadTs: ts }).parse(input)
        : z.strictObject({ channelId }).parse(input);
      return { scope, resource: 'slack:' + scope.channelId + ('threadTs' in scope ? ':' + scope.threadTs : '') };
    },
    actions: () => [action],
    async read(scope, call, oldest) {
      const items: SnapshotItem[] = [];
      let cursor: string | undefined;
      let watermark = oldest;
      for (let page = 0; page < 10; page++) {
        const data = object(
          await call(action, {
            channel: scope.channelId,
            ...(thread ? { ts: scope.threadTs } : {}),
            limit: 100,
            ...(cursor ? { cursor } : {}),
            ...(oldest ? { oldest } : {}),
          }),
        );
        if (data.ok === false || (data.channel && data.channel !== scope.channelId))
          throw new Error('Unexpected Slack scope');
        for (const row of list(data.messages)) {
          const id = ts.parse(row.ts);
          if (
            (row.channel && row.channel !== scope.channelId) ||
            (thread && id !== scope.threadTs && row.thread_ts !== scope.threadTs)
          )
            throw new Error('Unexpected Slack thread');
          if (!watermark || Number(id) > Number(watermark)) watermark = id;
          if (oldest && Number(id) <= Number(oldest)) continue;
          if (thread && id === scope.threadTs) continue;
          items.push({
            id,
            version: id,
            text: excerpt(row.text),
            partial: typeof row.text !== 'string' || row.text.length > 3000,
            timestamp: Math.floor(Number(id) * 1000),
          });
        }
        // Channel history is newest first. A single page establishes the starting fence.
        if (!oldest && !thread) return { identity: JSON.stringify(scope), items, watermark: watermark ?? '0.000000' };
        const next = object(data.response_metadata ?? {}).next_cursor;
        if (!next && !data.has_more) return { identity: JSON.stringify(scope), items, watermark };
        if (!next || next === cursor) throw new Error('Missing Slack cursor');
        cursor = identifier(next);
      }
      throw new Error('Slack page limit');
    },
  };
}
