import { describe, expect, it } from 'vitest';

import {
  claimLatestUnassignedUserTurn,
  shouldReplaceOptimisticUserRow,
  userMessageFromStreamPayload,
  userMessagesEquivalent,
} from '@/features/chat/messages/user-message-from-stream';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  stripImageUnderstandingContext,
} from '@/features/chat/messages/wire-text-scrub';

describe('stripImageUnderstandingContext', () => {
  it('removes generated image descriptions from visible user text', () => {
    const raw = '看看这张图\n\n[Image description: A detailed\nmultiline description.]';
    expect(stripImageUnderstandingContext(raw)).toBe('看看这张图');
  });

  it('removes image-understanding failures from visible user text', () => {
    const raw =
      '[1 image(s) attached but could not be described: Image model failed: invalid api key]';
    expect(stripImageUnderstandingContext(raw)).toBe('');
  });
});

describe('userMessageFromStreamPayload', () => {
  it('parses content blocks and strips media claim-check', () => {
    const msg = userMessageFromStreamPayload({
      timestamp: 42,
      content:
        'caption\n[media attached: media://inbound/x.png (image/png)]',
      media: [{ uri: 'media://inbound/x.png', type: 'photo', mimeType: 'image/png', name: 'x.png' }],
    });
    expect(msg?.role).toBe('user');
    expect(msg?.timestamp).toBe(42);
    expect(msg?.content[0]).toEqual({ type: 'text', text: 'caption' });
    expect(msg?.attachments?.[0]?.uri).toBe('media://inbound/x.png');
  });

  it('keeps image-only user messages text-free when server content only carries media metadata', () => {
    const msg = userMessageFromStreamPayload({
      timestamp: 42,
      content: '[media attached: screenshot.png (image/png, 48210 bytes)]',
      media: [{ uri: 'media://inbound/screenshot.png', type: 'photo', mimeType: 'image/png', name: 'screenshot.png' }],
    });
    expect(msg?.role).toBe('user');
    expect(msg?.content).toEqual([]);
    expect(msg?.attachments?.[0]?.uri).toBe('media://inbound/screenshot.png');
  });

  it('preserves the server turn id for edit-and-resend', () => {
    const msg = userMessageFromStreamPayload({
      turnId: 'turn-1',
      timestamp: 42,
      content: 'caption',
    });

    expect(msg?.turnId).toBe('turn-1');
  });

  it('parses Note context summaries from a realtime user message', () => {
    const msg = userMessageFromStreamPayload({
      content: 'analyze it',
      metadata: {
        sourceContexts: [{
          kind: 'note',
          sourceId: 'note-1',
          version: '42',
          title: 'Launch plan',
          tokenEstimate: 120,
        }],
      },
    });

    expect(msg?.contextRefs).toEqual([{
      kind: 'note',
      sourceId: 'note-1',
      version: '42',
      title: 'Launch plan',
      tokenEstimate: 120,
    }]);
  });

  it('preserves directory identity in a realtime user message', () => {
    const msg = userMessageFromStreamPayload({
      content: 'review it',
      metadata: {
        sourceContexts: [{
          kind: 'file', sourceId: 'folder-1', version: '7', title: 'mobile-ios',
          fileKind: 'directory',
        }],
      },
    });

    expect(msg?.contextRefs).toEqual([{
      kind: 'file', sourceId: 'folder-1', version: '7', title: 'mobile-ios',
      fileKind: 'directory',
    }]);
  });

  it('parses user_transcript text shortcut', () => {
    const msg = userMessageFromStreamPayload({ text: 'voice line', timestamp: 9 });
    expect(msg?.content[0]).toEqual({ type: 'text', text: 'voice line' });
  });

  it('keeps image media and hides generated understanding context', () => {
    const msg = userMessageFromStreamPayload({
      timestamp: 42,
      content: '[Image description: A blue interface.]',
      attachments: [
        {
          uri: 'media://inbound/x.png',
          type: 'photo',
          mimeType: 'image/png',
          name: 'x.png',
        },
      ],
    });

    expect(msg?.content).toEqual([]);
    expect(msg?.attachments).toEqual([
      expect.objectContaining({
        uri: 'media://inbound/x.png',
        type: 'image',
        mimeType: 'image/png',
      }),
    ]);
  });
});

describe('shouldReplaceOptimisticUserRow', () => {
  it('replaces an inline context send even when the server resolves a different label', () => {
    const document = {
      version: 1 as const,
      parts: [
        { type: 'context_ref' as const, refId: 'folder_ref' },
        { type: 'text' as const, text: ' 介绍下这个是什么?' },
      ],
    };
    const optimistic: Message = {
      role: 'user',
      content: [{ type: 'text', text: '@hello 介绍下这个是什么?' }],
      userTurnDocument: document,
      contextRefs: [{
        refId: 'folder_ref', kind: 'file', sourceId: 'folder-1', version: '7', title: 'hello',
        fileKind: 'directory',
      }],
      timestamp: 1000,
    };
    const server: Message = {
      role: 'user',
      content: [{ type: 'text', text: '@extensions/hello 介绍下这个是什么?' }],
      userTurnDocument: document,
      contextRefs: [{
        refId: 'folder_ref', kind: 'file', sourceId: 'folder-1', version: '7', title: 'extensions/hello',
        fileKind: 'directory',
      }],
      timestamp: 1005,
    };

    expect(shouldReplaceOptimisticUserRow(optimistic, server)).toBe(true);
    expect(userMessagesEquivalent(optimistic, server)).toBe(true);
  });

  it('replaces a multiline skill draft with its expanded server row', () => {
    const text = `/skill:build-xopc-local-app 请修复当前草稿。

- Add a book: Visible text was not found`;
    const optimistic: Message = {
      role: 'user',
      content: [{ type: 'text', text }],
      timestamp: 1000,
    };
    const server = userMessageFromStreamPayload({
      timestamp: 1005,
      content: `## Skill: build-xopc-local-app

Build a local XOPC app.

**Arguments**: 请修复当前草稿。

- Add a book: Visible text was not found`,
    });

    expect(server?.content[0]).toEqual({ type: 'text', text });
    expect(server && shouldReplaceOptimisticUserRow(optimistic, server)).toBe(true);
  });

  it('keeps optimistic attachments when an early server row has only matching text', () => {
    const optimistic: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'see image' }],
      attachments: [{ type: 'image', name: 'a.png', mimeType: 'image/png', data: 'abc' }],
      timestamp: 1000,
    };
    const server: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'see image' }],
      timestamp: 1005,
    };
    expect(shouldReplaceOptimisticUserRow(optimistic, server)).toBe(false);
  });

  it('keeps all optimistic attachments until the server row has all media metadata', () => {
    const optimistic: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'see images' }],
      attachments: [
        { type: 'image', name: 'a.png', mimeType: 'image/png', data: 'a' },
        { type: 'image', name: 'b.png', mimeType: 'image/png', data: 'b' },
      ],
      timestamp: 1000,
    };
    const partialServer: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'see images' }],
      attachments: [{ type: 'image', name: 'a.png', mimeType: 'image/png', uri: 'media://inbound/a.png' }],
      timestamp: 1005,
    };
    expect(shouldReplaceOptimisticUserRow(optimistic, partialServer)).toBe(false);
  });

  it('replaces optimistic send when server adds media metadata', () => {
    const optimistic: Message = {
      role: 'user',
      content: [{ type: 'text', text: 'see images' }],
      attachments: [{ type: 'image', name: 'a.png', mimeType: 'image/png', content: 'abc' }],
      timestamp: 1000,
    };
    const server: Message = {
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'see images\n[media attached: media://inbound/a.png (image/png)]',
        },
      ],
      attachments: [{ type: 'image', name: 'a.png', mimeType: 'image/png', uri: 'media://inbound/a.png' }],
      timestamp: 1005,
    };
    expect(shouldReplaceOptimisticUserRow(optimistic, server)).toBe(true);
  });
});

describe('userMessagesEquivalent', () => {
  it('matches by timestamp', () => {
    const a: Message = { role: 'user', content: [{ type: 'text', text: 'x' }], timestamp: 1 };
    const b: Message = { role: 'user', content: [{ type: 'text', text: 'y' }], timestamp: 1 };
    expect(userMessagesEquivalent(a, b)).toBe(true);
  });
});

describe('claimLatestUnassignedUserTurn', () => {
  it('claims an optimistic user row for the run', () => {
    const optimistic: Message = {
      role: 'user', content: [{ type: 'text', text: 'next' }], timestamp: 2,
    };

    expect(claimLatestUnassignedUserTurn([optimistic], 'run-2')[0]?.turnId).toBe('run-2');
  });

  it('does not steal the previous run user while a follow-up row is still in flight', () => {
    const previous: Message = {
      role: 'user', content: [{ type: 'text', text: 'first' }], timestamp: 1,
    };
    const messages: Message[] = [
      previous,
      { role: 'assistant', content: [{ type: 'text', text: 'first answer' }], timestamp: 2 },
    ];

    expect(claimLatestUnassignedUserTurn(messages, 'run-2')).toBe(messages);
    expect(previous.turnId).toBeUndefined();
  });
});
