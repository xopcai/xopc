import { describe, expect, it } from 'vitest';

import {
  formatQuotedMessageForLlm,
  messageReplyToInputSchema,
  prependQuotedMessageToContent,
  sessionInputCommandSchema,
  stripQuotedMessageEnvelope,
  stripRuntimeUserMessageEnvelope,
  toDisplayMessageReplyTo,
  truncateReplyExcerpt,
  truncateReplyPreview,
} from './index.js';

describe('message-reply contract', () => {
  it('validates replyTo input references and rejects empty objects', () => {
    expect(messageReplyToInputSchema.safeParse({ messageId: 'entry-1' }).success).toBe(true);
    expect(messageReplyToInputSchema.safeParse({ clientMessageId: 'cm-1' }).success).toBe(true);
    expect(messageReplyToInputSchema.safeParse({ messageId: 'entry-1', clientMessageId: 'cm-1' }).success).toBe(true);
    expect(messageReplyToInputSchema.safeParse({}).success).toBe(false);
    expect(messageReplyToInputSchema.safeParse({ messageId: 'entry-1', extra: true }).success).toBe(false);
  });

  it('accepts optional replyTo in sessionInputCommandSchema', () => {
    const parsed = sessionInputCommandSchema.safeParse({
      kind: 'append',
      clientMessageId: 'cm-2',
      expectedTranscriptId: 'tr-1',
      configVersion: 1,
      delivery: 'next',
      input: {
        content: 'Can you expand on that?',
        replyTo: { messageId: 'entry-1' },
      },
      origin: { type: 'system', source: 'cli' },
    });
    expect(parsed.success).toBe(true);
  });

  it('strips LLM-only excerpt in toDisplayMessageReplyTo', () => {
    const display = toDisplayMessageReplyTo({
      messageId: 'entry-1',
      role: 'assistant',
      authorName: 'Ada',
      preview: 'Short summary',
      excerpt: 'Much longer LLM-only excerpt',
      mediaSummary: '[Image]',
    });
    expect(display).toEqual({
      messageId: 'entry-1',
      role: 'assistant',
      authorName: 'Ada',
      preview: 'Short summary',
      mediaSummary: '[Image]',
    });
    expect(display && 'excerpt' in display).toBe(false);
  });

  it('formats, prepends, and strips quoted message envelopes cleanly', () => {
    const replyTo = {
      messageId: 'entry-42',
      role: 'assistant' as const,
      authorName: 'Ada',
      preview: 'Book Tabelog next',
      excerpt: 'Whenever you want to look up or book a restaurant on Tabelog — just say the word!',
    };
    const block = formatQuotedMessageForLlm(replyTo);
    expect(block).toContain('<quoted_message role="assistant" id="entry-42" author="Ada">');
    expect(block).toContain('Tabelog');
    expect(block).toContain('</quoted_message>');

    const combined = prependQuotedMessageToContent('Book a table for 2 tonight', replyTo);
    expect(combined).toContain('<quoted_message ');
    expect(combined).toContain('Book a table for 2 tonight');
    expect(prependQuotedMessageToContent(combined, replyTo)).toBe(combined);
    expect(stripQuotedMessageEnvelope(combined)).toBe('Book a table for 2 tonight');
    expect(stripRuntimeUserMessageEnvelope(combined)).toBe('Book a table for 2 tonight');

    const parts = prependQuotedMessageToContent([{ type: 'text', text: 'Check this' }], replyTo);
    expect(Array.isArray(parts)).toBe(true);
    expect((parts[0] as { text: string }).text).toContain('Check this');
  });

  it('truncates preview and excerpt safely', () => {
    expect(truncateReplyPreview('hello   \n  world', 20)).toBe('hello world');
    expect(truncateReplyPreview('a'.repeat(200), 10)).toBe('aaaaaaaaa…');
    expect(truncateReplyExcerpt('b'.repeat(50), 20)).toContain('[quoted message truncated]');
  });
});
