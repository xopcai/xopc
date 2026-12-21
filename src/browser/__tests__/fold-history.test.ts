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
  function extraction(revision: number, { tab = 'tab-1', offset = 0, total = 1400, body = 'a', url = 'https://example.org/detail' } = {}): AgentMessage {
    const text = [
      'Session: sess-1', `Tab: ${tab}`, `Revision: ${revision}`,
      `Extracted: chars ${offset}-${offset + 700} of ${total}`,
      '<untrusted_page_observation>', `URL: ${url}`, 'Title: Product details',
      body.repeat(700), '</untrusted_page_observation>',
    ].join('\n');
    return {
      role: 'toolResult', toolCallId: `read-${revision}`, toolName: 'browser_use', isError: false,
      timestamp: revision, content: [{ type: 'text', text }],
    };
  }

  it('keeps the serialized prefix stable between pairs of independent reads', () => {
    const reads = Array.from({ length: 7 }, (_, i) => extraction(i, { total: 700, url: `https://example.org/${i}` }));
    for (const n of [4, 6]) {
      const prefix = foldOlderBrowserObservations(reads.slice(0, n), 1, 3, true);
      const next = foldOlderBrowserObservations(reads.slice(0, n + 1), 1, 3, true);
      expect(JSON.stringify(next.slice(0, n))).toBe(JSON.stringify(prefix));
      expect(prefix.slice(-2)).toEqual(reads.slice(n - 2, n));
      expect(prefix[n - 3]).not.toBe(reads[n - 3]);
      expect(foldOlderBrowserObservations(reads.slice(0, n))[n - 3]).toBe(reads[n - 3]);
    }
  });

  it('protects continuation ranges, batches and failures at a cache fold boundary', () => {
    const second = extraction(2, { total: 700 });
    if (second.role !== 'toolResult' || second.content[0]?.type !== 'text') throw new Error('Missing read');
    const text = second.content[0].text;
    const protectedReads = [
      extraction(2, { offset: 700 }),
      extraction(2),
      { ...second, content: [{ type: 'text' as const, text: text.replace('of 700', 'of 1400 — next offset 700') }] },
      { ...second, content: [...second.content, { type: 'text' as const, text: 'Another result' }] },
      { ...second, isError: true },
    ];
    for (const protectedRead of protectedReads) {
      const reads = [extraction(1), protectedRead, extraction(3, { body: 'b' }), extraction(4, { body: 'c' })];
      expect(foldOlderBrowserObservations(reads, 1, 3, true)[1]).toBe(protectedRead);
    }
  });

  it('keeps the newest copy of identical reads without modifying the source transcript', () => {
    const earlier = extraction(3);
    const latest = extraction(4);
    const messages = [earlier, latest];
    const projected = foldOlderBrowserObservations(messages);
    expect(projected[0]).toMatchObject({ content: [{ text: expect.stringContaining('Identical read retained') }] });
    expect(projected[1]).toBe(latest);
    expect(JSON.stringify(projected).split('a'.repeat(700))).toHaveLength(2);
    expect(JSON.stringify(earlier)).toContain('a'.repeat(700));
  });

  it('retains unique evidence alongside a duplicate in a batch', () => {
    const batch = extraction(1);
    const other = extraction(2, { body: 'b', url: 'https://example.org/other' });
    if (batch.role !== 'toolResult' || other.role !== 'toolResult') throw new Error('Missing tool result');
    batch.content = [...batch.content, ...other.content];
    const [folded] = foldOlderBrowserObservations([batch, extraction(3)]);
    expect(folded).toMatchObject({ content: [
      { text: expect.stringContaining('Identical read retained') }, other.content[0],
    ] });
  });

  it('does not merge different ranges, page contents, tabs, origins or failed reads', () => {
    const earlier = extraction(1);
    const failed = extraction(2);
    if (failed.role !== 'toolResult') throw new Error('Missing tool result');
    failed.isError = true;
    for (const latest of [extraction(2, { offset: 700 }), extraction(2, { body: 'b' }),
      extraction(2, { tab: 'tab-2' }), extraction(2, { url: 'https://example.net/detail' }), failed]) {
      expect(foldOlderBrowserObservations([earlier, latest])[0]).toBe(earlier);
    }
  });

  it('retires stale controls and images only after a newer same-tab extraction navigates away', () => {
    const url = 'https://example.org/list';
    const dom = makeBrowserResult(3, url, true, 'Keep this list evidence');
    if (dom.role !== 'toolResult' || dom.content[0]?.type !== 'text') throw new Error('Missing observation');
    dom.content[0].text = 'Browser: Playwright\n' + dom.content[0].text;
    for (const latest of [extraction(2), extraction(3), extraction(4, { tab: 'other' }), extraction(4, { url })]) {
      expect(foldOlderBrowserObservations([dom, latest])[0]).toBe(dom);
    }
    const [older, active] = foldOlderBrowserObservations([dom, extraction(4)]);
    expect(older).toMatchObject({ content: [{ text: expect.stringContaining('Keep this list evidence') }] });
    expect(JSON.stringify(older)).not.toMatch(/xopc-e1|BASE64_IMG/);
    expect(JSON.stringify(active)).toContain('a'.repeat(700));
  });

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

describe('cache-stable browser history', () => {
  const at = (i: number) => makeBrowserResult(i, 'https://example.org/page/' + i, false, 'Fact ' + i);
  const project = (rows: AgentMessage[]) => foldOlderBrowserObservations(rows, 1, 3, true);

  it('keeps the bytes of each short pair stable, then folds both together without altering stored results', () => {
    const rows = Array.from({ length: 14 }, (_, i) => at(i + 1));
    const stored = structuredClone(rows);
    for (let i = 1; i < rows.length; i += 2) {
      const old = project(rows.slice(0, i));
      const next = project(rows.slice(0, i + 1));
      expect(JSON.stringify(next.slice(0, i))).toBe(JSON.stringify(old));
      expect(next.at(-2)).toBe(rows[i - 1]);
      if (i > 1) expect(JSON.stringify(next.slice(0, i - 1))).not.toContain('xopc-e1');
    }
    expect(rows).toEqual(stored);
    expect(foldOlderBrowserObservations(rows.slice(0, 2))[0]).not.toBe(rows[0]);
  });

  it('never defers across user, tool, scope, error, image or byte-limit boundaries', () => {
    const first = at(1);
    const second = at(2);
    if (first.role !== 'toolResult' || first.content[0]?.type !== 'text') throw new Error('Missing result');
    const text = first.content[0].text;
    const alter = (body: string): AgentMessage => ({ ...first, content: [{ type: 'text', text: body }] });
    for (const rows of [
      [first, { role: 'user' as const, content: 'Next', timestamp: 3 }, second],
      [first, { ...first, toolName: 'write_file' }, second],
      [first, makeBrowserResult(2, 'https://other.example.org/')],
      [first, at(1)], [alter(text.replace('tab-1', 'tab-2')), second],
      [alter(text.replace('sess-1', 'sess-2')), second],
      [alter(text + '界'.repeat(1024)), second],
      [makeBrowserResult(1, 'https://example.org/', true), second],
      [{ ...first, isError: true }, second],
    ]) {
      expect(JSON.stringify(project(rows)[0])).not.toMatch(/xopc-e1|BASE64_IMG/);
    }
    const assistant = { role: 'assistant', content: [], timestamp: 2 } as unknown as AgentMessage;
    expect(project([first, assistant, second])[0]).toBe(first);
  });

  it('never resurrects controls after navigation followed by an unrelated query', () => {
    const old = makeBrowserResult(1, 'https://example.org/one', true);
    const read = (header: string): AgentMessage => ({
      role: 'toolResult', toolName: 'browser_use', isError: false, timestamp: 3, toolCallId: header,
      content: [{ type: 'text', text: 'Session: sess-1\nTab: tab-1\nRevision: 2\n' + header
        + '\n<untrusted_page_observation>\nURL: https://example.org/two\nTitle: Current\n</untrusted_page_observation>' }],
    });
    const first = [old, read('Extracted: chars 0-10 of 10')];
    const next = project([...first, read('DomQuery: .result')]);
    expect(next.slice(0, 2)).toEqual(project(first));
    expect(JSON.stringify(next[0])).not.toMatch(/xopc-e1|BASE64_IMG/);
  });
});

describe('browser script tool folding', () => {
  function makeScriptResult(
    id: number,
    url: string,
    body: string,
    options: { withImage?: boolean; isError?: boolean } = {},
  ): AgentMessage {
    const text = `[Browser | Driver: Built-in Chromium | Tabs: 1 | URL: ${url} | Title: Page ${id}]\n${body}`;
    return {
      role: 'toolResult',
      toolCallId: `script-${id}`,
      toolName: 'browser',
      isError: Boolean(options.isError),
      timestamp: id,
      content: options.withImage
        ? [{ type: 'text', text }, { type: 'image', mimeType: 'image/png', data: `BASE64_${id}` }]
        : [{ type: 'text', text }],
    } as AgentMessage;
  }

  it('drops stale screenshots from older browser results while keeping only the latest screenshot and folding verbose older output', () => {
    const verbose = '<script>snapshot</script> ' + 'line '.repeat(400);
    const shortJson = '{"price":"$19"}';
    const messages: AgentMessage[] = [
      { role: 'user', content: 'check pages', timestamp: 0 } as AgentMessage,
      makeScriptResult(1, 'https://a.example', verbose, { withImage: true }),
      makeScriptResult(2, 'https://b.example', shortJson, { withImage: true }),
      makeScriptResult(3, 'https://c.example', verbose, { withImage: true }),
      makeScriptResult(4, 'https://d.example', verbose, { withImage: true }),
      makeScriptResult(5, 'https://e.example', shortJson, { withImage: true }),
    ];

    const folded = foldOlderBrowserObservations(messages, 1, 3);

    // 1 is outside window and verbose: folded and image dropped.
    const r1 = folded[1] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r1.content).toHaveLength(1);
    expect(r1.content[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('[Earlier browser result folded to save context]'),
    });
    expect(JSON.stringify(r1)).toContain('https://a.example');
    expect(JSON.stringify(r1)).toContain('‹script›snapshot‹/script›');
    expect(JSON.stringify(r1)).not.toContain('BASE64_1');

    // 2 is outside window but short: preserves short JSON text while dropping stale image.
    const r2 = folded[2] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r2.content).toHaveLength(1);
    expect(r2.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining(shortJson) });
    expect(JSON.stringify(r2)).not.toContain('BASE64_2');

    // 3 and 4 are within window: preserve verbose text but drop stale images.
    const r3 = folded[3] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r3.content).toHaveLength(1);
    expect(r3.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('line '.repeat(400)) });
    expect(JSON.stringify(r3)).not.toContain('BASE64_3');

    const r4 = folded[4] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r4.content).toHaveLength(1);
    expect(JSON.stringify(r4)).not.toContain('BASE64_4');

    // 5 (latest): keeps both text and image intact.
    const r5 = folded[5] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(r5.content).toHaveLength(2);
    expect(r5.content[1]).toMatchObject({ type: 'image', data: 'BASE64_5' });
  });

  it('keeps prefix stable in pair-fold cache mode for verbose browser script results', () => {
    const verbose = 'snapshot '.repeat(250);
    const rows = Array.from({ length: 7 }, (_, i) => makeScriptResult(i + 1, `https://example.org/${i}`, verbose));
    for (const n of [4, 6]) {
      const prefix = foldOlderBrowserObservations(rows.slice(0, n), 1, 3, true);
      const next = foldOlderBrowserObservations(rows.slice(0, n + 1), 1, 3, true);
      expect(JSON.stringify(next.slice(0, n))).toBe(JSON.stringify(prefix));
    }
  });

  it('strips stale screenshots from older error results without folding their error text', () => {
    const errBody = 'Error (SCRIPT_ERROR): ' + 'trace '.repeat(300);
    const rows = [
      makeScriptResult(1, 'https://err.example', errBody, { withImage: true, isError: true }),
      makeScriptResult(2, 'https://a.example', 'ok'),
      makeScriptResult(3, 'https://b.example', 'ok'),
      makeScriptResult(4, 'https://c.example', 'ok'),
      makeScriptResult(5, 'https://d.example', 'ok'),
    ];
    const folded = foldOlderBrowserObservations(rows, 1, 3);
    const first = folded[0] as Extract<AgentMessage, { role: 'toolResult' }>;
    expect(first.content).toHaveLength(1);
    expect(first.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Error (SCRIPT_ERROR)') });
    expect(JSON.stringify(first)).not.toContain('BASE64_1');
  });
});
