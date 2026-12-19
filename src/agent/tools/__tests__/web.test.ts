import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('undici', async importOriginal => ({
  ...await importOriginal<typeof import('undici')>(),
  fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
}));

import { createWebFetchTool, createWebSearchTool, extractReadableText } from '../web.js';
import { applyDomainClausesToQuery } from '../search/types.js';
import { parseArxivAtomFeed } from '../search/providers/academic.js';

describe('createWebFetchTool', () => {
  it('rejects redirects to internal addresses before fetching the target', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }));
    vi.stubGlobal('fetch', fetch);
    const result = await createWebFetchTool(() => undefined).execute('redirect', { url: 'https://example.com' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.details).toMatchObject({ error: expect.stringContaining('Blocked') });
  });

  it('rejects oversized bodies while streaming and reports truncation explicitly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x'.repeat(6_000_001))));
    expect((await createWebFetchTool(() => undefined).execute('large', { url: 'https://example.com' })).details).toMatchObject({ error: 'Response too large' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('a'.repeat(200), { headers: { 'content-type': 'text/plain' } })));
    expect((await createWebFetchTool(() => undefined).execute('small', { url: 'https://example.com', maxChars: 100 })).details).toMatchObject({ truncated: true, complete: false });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('extracts readable article text with the lightweight DOM runtime', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      `<!doctype html>
      <html>
        <head><title>Example article</title></head>
        <body>
          <nav>Navigation that should not become the article body.</nav>
          <article>
            <h1>Useful heading</h1>
            <p>This is a sufficiently detailed paragraph for readable article extraction.</p>
            <p>A second meaningful paragraph gives the readability scorer enough content.</p>
          </article>
        </body>
      </html>`,
      { headers: { 'content-type': 'text/html; charset=utf-8' } },
    )));

    const tool = createWebFetchTool(() => undefined);
    const result = await tool.execute('test-call', { url: 'https://example.com/article' });
    const text = result.content[0]?.type === 'text' ? result.content[0].text : '';

    expect(text).toContain('Useful heading');
    expect(text).toContain('sufficiently detailed paragraph');
    expect(text).not.toContain('Navigation that should not become');
  });

  it('preserves Markdown headings, tables, and supports offset pagination', async () => {
    const html = `<!doctype html><html><body><article>
      <h1>Pricing Comparison</h1>
      <p>This comparison table covers current enterprise tiers and documented rate limits across regions.</p>
      <table>
        <thead><tr><th>Tier</th><th>Price</th></tr></thead>
        <tbody><tr><td>Pro</td><td>$20/mo</td></tr><tr><td>Team</td><td>$40/mo</td></tr></tbody>
      </table>
      <p>Additional contract notes and SLA details follow for regulated enterprise deployments worldwide.</p>
    </article></body></html>`;
    const md = await extractReadableText(html, 'https://example.com/pricing');
    expect(md).toContain('# Pricing Comparison');
    expect(md).toContain('| Tier | Price |');
    expect(md).toContain('| Pro | $20/mo |');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('0123456789abcdefghij', {
      headers: { 'content-type': 'text/plain' },
    })));
    const tool = createWebFetchTool(() => undefined);
    const page1 = await tool.execute('p1', { url: 'https://example.com/data.txt', maxChars: 10, offset: 0 });
    expect(page1.details).toMatchObject({ truncated: true, offset: 0, nextOffset: 10, totalChars: 20 });
    expect((page1.content[0] as { text: string }).text).toContain('0123456789');

    const page2 = await tool.execute('p2', { url: 'https://example.com/data.txt', maxChars: 10, offset: 10 });
    expect(page2.details).toMatchObject({ truncated: false, offset: 10, totalChars: 20 });
    expect((page2.content[0] as { text: string }).text).toBe('abcdefghij');
  });

  it('adds an actionable pivot hint when a host blocks direct HTTP fetch with 403', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Forbidden', { status: 403 })));
    const result = await createWebFetchTool(() => undefined).execute('waf-403', { url: 'https://example.com/protected' });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('HTTP 403');
    expect(text).toContain('Do not retry other pages on the same blocked host');
    expect(text).toContain('delegate_subagent(mode="browser")');
  });
});

describe('Search v2 filters and academic provider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('synthesizes include/exclude domain clauses cleanly', () => {
    expect(applyDomainClausesToQuery('llm agents', {
      includeDomains: ['https://arxiv.org/abs/1', 'openai.com'],
      excludeDomains: ['pinterest.com'],
    })).toBe('llm agents (site:arxiv.org OR site:openai.com) -site:pinterest.com');
  });

  it('parses arXiv Atom feeds and routes topic="academic" to arXiv first', async () => {
    const atom = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>https://arxiv.org/abs/2601.12345v1</id>
          <published>2026-01-15T12:00:00Z</published>
          <title>Deep Multi-Agent Research Systems</title>
          <summary>We evaluate hierarchical planning and source-grounded synthesis.</summary>
          <author><name>Jane Doe</name></author>
          <author><name>John Smith</name></author>
        </entry>
      </feed>`;
    const parsed = parseArxivAtomFeed(atom, 5);
    expect(parsed).toEqual([{
      title: 'Deep Multi-Agent Research Systems',
      url: 'https://arxiv.org/abs/2601.12345v1',
      description: 'Authors: Jane Doe, John Smith. We evaluate hierarchical planning and source-grounded synthesis.',
      source: 'arxiv',
      publishedAt: '2026-01-15T12:00:00Z',
    }]);

    vi.stubGlobal('fetch', vi.fn(async () => new Response(atom, {
      status: 200,
      headers: { 'content-type': 'application/atom+xml' },
    })));
    const search = createWebSearchTool(() => undefined);
    const result = await search.execute('acad-1', { query: 'multi-agent research', topic: 'academic', count: 3 });
    expect(result.details).toMatchObject({ provider: 'arxiv' });
    expect((result.content[0] as { text: string }).text).toContain('Deep Multi-Agent Research Systems [2026-01-15T12:00:00Z]');
  });
});
