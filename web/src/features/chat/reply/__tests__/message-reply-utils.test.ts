import { describe, expect, it } from 'vitest';

import type { Message } from '@/features/chat/messages/messages.types';
import {
  buildReplyTargetFromMessage,
  findMessageIndexByReplyId,
  toOptimisticReplyTo,
  toWireReplyTo,
} from '@/features/chat/reply/message-reply-utils';

describe('message-reply-utils', () => {
  it('builds a reply target for persisted assistant and user messages', () => {
    const assistantMsg: Message = {
      role: 'assistant',
      transcriptEntryId: 'entry-1',
      content: [{ type: 'text', text: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!' }],
    };
    const target = buildReplyTargetFromMessage(assistantMsg, { assistantName: 'mic' });
    expect(target).toEqual({
      messageId: 'entry-1',
      role: 'assistant',
      authorName: 'mic',
      preview: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!',
    });
    expect(toWireReplyTo(target)).toEqual({ messageId: 'entry-1' });
    expect(toOptimisticReplyTo(target)).toEqual({
      messageId: 'entry-1',
      role: 'assistant',
      authorName: 'mic',
      preview: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!',
    });
  });

  it('supports media-only messages and rejects failed or unpersisted messages', () => {
    const mediaMsg: Message = {
      role: 'user',
      clientMessageId: 'cm-1',
      content: [],
      attachments: [{ type: 'image', mimeType: 'image/png', name: 'shot.png' }],
    };
    expect(buildReplyTargetFromMessage(mediaMsg)).toMatchObject({
      clientMessageId: 'cm-1',
      role: 'user',
      preview: '[Image]',
      mediaSummary: '[Image]',
    });

    expect(buildReplyTargetFromMessage({
      role: 'user',
      deliveryStatus: 'failed',
      clientMessageId: 'cm-fail',
      content: [{ type: 'text', text: 'oops' }],
    })).toBeNull();

    expect(buildReplyTargetFromMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'streaming without id' }],
    })).toBeNull();
  });

  it('finds message index by transcriptEntryId or clientMessageId', () => {
    const messages: Message[] = [
      { role: 'user', clientMessageId: 'cm-1', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', transcriptEntryId: 'entry-2', content: [{ type: 'text', text: 'hello' }] },
    ];
    expect(findMessageIndexByReplyId(messages, 'cm-1')).toBe(0);
    expect(findMessageIndexByReplyId(messages, 'entry-2')).toBe(1);
    expect(findMessageIndexByReplyId(messages, 'missing')).toBe(-1);
  });
});
