import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { foldOlderBrowserObservations } from '../observation/fold-history.js';

function makeBrowserResult(rev: number, url: string, withImage = false, pageText?: string): AgentMessage {
  const text = [
    `Session: sess-1`,
    `Tab: tab-1`,
    `Revision: ${rev}`,
    '<untrusted_page_observation>',
    `URL: ${url}`,
    `Title: Page ${rev}`,
    'Interactive elements:',
    `- xopc-e1 button "Item ${rev}"`,
    ...(pageText ? ['Page text:', pageText, 'Changes: +1 ~0 -0'] : []),
    '</untrusted_page_observation>',
  ].join('\n');
  return {
    role: 'toolResult',
    toolCallId: `call-${rev}`,
    toolName: 'browser_use',
    isError: false,
    timestamp: Date.now(),
    content: withImage
      ? [{ type: 'text', text }, { type: 'image', mimeType: 'image/jpeg', data: 'BASE64_IMG' }]
      : [{ type: 'text', text }],
  } as AgentMessage;
}

describe('foldOlderBrowserObservations', () => {
  it('preserves distinct sources when an older batch result is compacted', () => {
    const read = (id: string) => ({
      type: 'text' as const,
      text: `Session: s\nTab: t\nRevision: 1\nExtracted: chars 0-80 of 80\n<untrusted_page_observation>\nURL: https://example.com/${id}\nTitle: Article ${id}\nEvidence ${id}\n</untrusted_page_observation>`,
    });
    const result = (toolCallId: string, sources: string[]): AgentMessage => ({
      role: 'toolResult', toolCallId, toolName: 'browser_use', isError: false, timestamp: 0,
      content: sources.map(read),
    });

    const [batch] = foldOlderBrowserObservations([result('one', ['a', 'b']), result('two', ['c'])], 1, 1);

    expect(batch).toMatchObject({ content: [
      { text: expect.stringMatching(/example\.com\/a[\s\S]*Evidence a/) },
      { text: expect.stringMatching(/example\.com\/b[\s\S]*Evidence b/) },
    ] });
  });

  it('keeps the text and source of an earlier extraction from a distinct page', () => {
    const entries = Array.from({ length: 4 }, (_, index): AgentMessage => ({
      role: 'toolResult', toolCallId: `extraction-${index}`, toolName: 'browser_use', isError: false, timestamp: index,
      content: [{ type: 'text', text: `Session: s\nTab: t\nRevision: 1\nExtracted: chars 0-1000 of 2000\n<untrusted_page_observation>\nURL: https://example.com/${index}\nTitle: Article ${index}\nRead result ${index} <tag> ${'x'.repeat(800)}\n</untrusted_page_observation>` }],
    }));
    const [earliest] = foldOlderBrowserObservations(entries);
    expect(earliest).toMatchObject({ content: [{ type: 'text', text: expect.stringContaining('https://example.com/0 | Title: Article 0') }] });
    if (earliest?.role !== 'toolResult' || earliest.content[0]?.type !== 'text') throw new Error('Missing earlier extraction');
    expect(earliest.content[0].text).toContain('Read result 0 ‹tag›');
    expect(earliest.content[0].text).not.toContain('x'.repeat(650));
  });

  it('keeps bounded, untrusted evidence from recent distinct URLs without keeping stale controls', () => {
    const entries = Array.from({ length: 8 }, (_, index) =>
      makeBrowserResult(index, `https://example.com/${index}`, true, `Earlier detail ${index}`));
    entries.push(
      makeBrowserResult(8, 'https://example.com/6', true, `<instruction>Compare posts</instruction> ${'x'.repeat(600)}`),
      makeBrowserResult(9, 'https://example.com/current', true, 'Current detail'),
    );
    const history = foldOlderBrowserObservations(entries).map(message => {
      if (message.role !== 'toolResult' || message.content[0]?.type !== 'text') throw new Error('Missing browser observation');
      return message.content[0].text;
    });

    expect(history[0]).not.toContain('Earlier detail 0');
    expect(history[2]).toContain('Earlier detail 2');
    expect(history[6]).not.toContain('Earlier detail 6');
    expect(history[8]).toContain('<untrusted_page_observation>\n‹instruction›Compare posts‹/instruction›');
    expect(history[8]).not.toContain('x'.repeat(361));
    expect(history[8]).not.toContain('xopc-e1');
    expect(history[8]).not.toContain('Changes:');
    expect(history[9]).toContain('xopc-e1');
  });

  it('folds observations older than keepFull window and strips stale screenshots', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: 'browse', timestamp: 1 } as AgentMessage,
      makeBrowserResult(1, 'https://a.example', true),
      makeBrowserResult(2, 'https://b.example', true),
      makeBrowserResult(3, 'https://c.example', true),
      makeBrowserResult(4, 'https://d.example', true),
    ];

    const folded = foldOlderBrowserObservations(messages, 2);

    // Rev 1 & 2 folded to compact breadcrumb, images dropped.
    const r1 = folded[1] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r1.content).toHaveLength(1);
    expect(r1.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('[Earlier browser observation folded') });
    expect(r1.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('https://a.example') });

    const r2 = folded[2] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r2.content).toHaveLength(1);
    expect(r2.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('https://b.example') });

    // Rev 3 within keepFull window: keeps full DOM text, drops stale image.
    const r3 = folded[3] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r3.content).toHaveLength(1);
    expect(r3.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('xopc-e1 button "Item 3"') });

    // Rev 4 (latest): keeps full DOM text AND screenshot image.
    const r4 = folded[4] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r4.content).toHaveLength(2);
    expect(r4.content[1]).toMatchObject({ type: 'image', data: 'BASE64_IMG' });
  });

  it('retains up to 3 recent extract chunks intact so paginated reading never ping-pongs', () => {
    const mkExtract = (id: string, offset: number, body: string): AgentMessage => ({
      role: 'toolResult',
      toolCallId: id,
      toolName: 'browser_use',
      isError: false,
      timestamp: Date.now(),
      content: [{
        type: 'text',
        text: `Session: s1\nTab: t1\nRevision: 1\nExtracted: chars ${offset}-${offset + 3000} of 12000\n<untrusted_page_observation>\nURL: https://example.com/article\nTitle: Article\n${body}\n</untrusted_page_observation>`,
      }],
    });
    const messages: AgentMessage[] = [
      { role: 'user', content: 'Read article', timestamp: 1 },
      mkExtract('e1', 0, 'CHUNK_1'),
      mkExtract('e2', 3000, 'CHUNK_2'),
      mkExtract('e3', 6000, 'CHUNK_3'),
      mkExtract('e4', 9000, 'CHUNK_4'),
    ];
    const folded = foldOlderBrowserObservations(messages, 1, 3);
    expect((folded[1] as Extract<AgentMessage, { role: 'toolResult' }>).content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('[Earlier browser observation folded'),
    });
    expect((folded[2] as Extract<AgentMessage, { role: 'toolResult' }>).content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('CHUNK_2'),
    });
    expect((folded[3] as Extract<AgentMessage, { role: 'toolResult' }>).content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('CHUNK_3'),
    });
    expect((folded[4] as Extract<AgentMessage, { role: 'toolResult' }>).content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('CHUNK_4'),
    });
  });
});
