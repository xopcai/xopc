import { describe, expect, it } from 'vitest';

import {
  InternalContextOutputFilter,
  sanitizeAssistantOutput,
} from '../assistant-output-sanitize.js';
import { stripRuntimeUserMessageEnvelope, stripTurnContextBlocks } from '../user-message-display.js';

describe('InternalContextOutputFilter and sanitizeAssistantOutput', () => {
  it('returns clean assistant output untouched', () => {
    const text = 'Here is your summary:\n\n- 2 < 3 and 5 > 1\n- Use <div> for HTML examples.';
    expect(sanitizeAssistantOutput(text)).toBe(text);
  });

  it('strips leaked <turn_context> blocks anywhere in assistant output', () => {
    const leaked = [
      '<turn_context>',
      'Your human sent this message from Slack.',
      'It is Sunday, November 29, 2026 at 10:36:00 (Asia/Shanghai, UTC+08:00).',
      '</turn_context>',
      '',
      'Sure, I checked your schedule.',
    ].join('\n');
    expect(sanitizeAssistantOutput(leaked)).toBe('Sure, I checked your schedule.');
  });

  it('strips <runtime_context>, <user-context>, and <source_contexts> blocks', () => {
    const leaked = [
      'Before.',
      '<runtime_context>\n## Runtime\nsecret\n</runtime_context>',
      '<user-context>\nPrivate memory\n</user-context>',
      '<source_contexts>\n<source_context kind="device_context" id="d1" version="1">snap</source_context>\n</source_contexts>',
      'After.',
    ].join('\n');
    expect(sanitizeAssistantOutput(leaked)).toBe('Before.\nAfter.');
  });

  it('strips leaked blocks split across arbitrary streaming chunks without leaking bytes', () => {
    const full = 'Hello!\n<turn_context>\nIt is Sunday.\n</turn_context>\nDone.';
    for (const chunkSize of [1, 2, 3, 5, 7, 13]) {
      const filter = new InternalContextOutputFilter();
      let streamed = '';
      for (let i = 0; i < full.length; i += chunkSize) {
        streamed += filter.append(full.slice(i, i + chunkSize));
      }
      streamed += filter.append('', true);
      expect(streamed).toBe('Hello!\nDone.');
      expect(streamed).not.toContain('turn_context');
      expect(streamed).not.toContain('Sunday');
    }
  });

  it('drops truncated unclosed internal context block at EOF', () => {
    const filter = new InternalContextOutputFilter();
    let streamed = '';
    streamed += filter.append('Visible answer.\n<turn_con');
    streamed += filter.append('text>\nYour human sent this message');
    streamed += filter.append('', true);
    expect(streamed.trim()).toBe('Visible answer.');
  });

  it('strips stray orphan closing/opening internal tags and self-closing device refs', () => {
    const text = 'Hi </turn_context> <source_device id="phone-1"/> there.';
    const cleaned = sanitizeAssistantOutput(text);
    expect(cleaned).not.toContain('turn_context');
    expect(cleaned).not.toContain('source_device');
    expect(cleaned.replace(/\s+/g, ' ')).toBe('Hi there.');
  });

  it('preserves literal inline backtick mentions of tag names during code discussions', () => {
    const text = 'We inject `<turn_context>` at request time and never persist `</turn_context>`.';
    expect(sanitizeAssistantOutput(text)).toBe(text);

    const filter = new InternalContextOutputFilter();
    let out = '';
    for (const ch of text) out += filter.append(ch);
    out += filter.append('', true);
    expect(out).toBe(text);
  });

  it('still strips actual leaked blocks even if wrapped inside a fenced code block', () => {
    const leaked = '```xml\n<turn_context>\nYour human sent this message from Slack.\n</turn_context>\n```\nActual reply.';
    const cleaned = sanitizeAssistantOutput(leaked);
    expect(cleaned).not.toContain('turn_context');
    expect(cleaned).not.toContain('Your human sent this message');
    expect(cleaned).toContain('Actual reply.');
  });
});

describe('stripTurnContextBlocks and stripRuntimeUserMessageEnvelope', () => {
  it('strips trailing <turn_context> blocks from user display text', () => {
    const raw = 'What is the weather?\n\n<turn_context>\nIt is Sunday.\n</turn_context>';
    expect(stripTurnContextBlocks(raw)).toBe('What is the weather?');
    expect(stripRuntimeUserMessageEnvelope(raw)).toBe('What is the weather?');
  });
});
