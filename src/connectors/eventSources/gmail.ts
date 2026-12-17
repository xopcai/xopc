import { z } from 'zod';

import { excerpt, identifier, list, object, type PollDefinition } from './contracts.js';

const action = { id: 'GMAIL_FETCH_MESSAGE_BY_THREAD_ID', fields: ['thread_id'] };
export const gmail: PollDefinition = {
  id: 'gmail.thread',
  type: 'message.received',
  version: 1,
  toolkit: 'gmail',
  example: { threadId: '18fa02cae121215d' },
  normalize(input) {
    const scope = z.strictObject({ threadId: z.string().regex(/^[A-Za-z0-9_-]{5,128}$/) }).parse(input);
    return { scope, resource: 'gmail:' + scope.threadId };
  },
  actions: () => [action],
  async read(scope, call) {
    const data = object(await call(action, { thread_id: scope.threadId }));
    const thread = object(data.thread ?? data);
    if ((thread.id && thread.id !== scope.threadId) || thread.nextPageToken || thread.next_page_token)
      throw new Error('Incomplete Gmail thread');
    const items = list(thread.messages).flatMap((row) => {
      if ((row.threadId ?? row.thread_id) !== scope.threadId) throw new Error('Unexpected Gmail thread');
      const id = identifier(row.id ?? row.messageId ?? row.message_id);
      const labels = row.labelIds ?? row.label_ids;
      if (Array.isArray(labels) && labels.some((v) => v === 'DRAFT' || v === 'SENT')) return [];
      const date = Number(row.internalDate ?? row.internal_date);
      return [
        {
          id,
          version: id,
          text: excerpt(row.snippet ?? row.preview),
          partial: true,
          ...(Number.isSafeInteger(date) ? { timestamp: date } : {}),
        },
      ];
    });
    return { identity: String(scope.threadId), items };
  },
};
