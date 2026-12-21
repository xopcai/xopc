import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { completeSimple } from '@earendil-works/pi-ai/compat';

vi.mock('undici', async (importOriginal) => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: (...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args),
}));

import {
  stripHtmlBoilerplate,
  MAX_RAW_HTML_CHARS_FOR_WEB_EXTRACT,
  DEFAULT_WEB_EXTRACT_MAX_LENGTH,
} from '../web-extract.js';
import { createWebFetchTool } from '../web.js';
import { ConfigSchema } from '../../../config/schema.js';
import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';

vi.mock('@earendil-works/pi-ai/compat', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@earendil-works/pi-ai/compat')>();
  return { ...mod, completeSimple: vi.fn() };
});

vi.mock('../../../providers/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../providers/index.js')>();
  return { ...actual, getApiKey: vi.fn(async () => 'test-api-key') };
});

function htmlBody(inner: string) {
  return `<html><head></head><body>${inner}</body></html>`;
}

function configWithGlobalModel() {
  initializeTestAgentCatalog({
    defaults: {
      models: { chat: { primary: 'anthropic/claude-sonnet-4-6', fallbacks: [] }, intents: {} },
      skills: { mode: 'all-enabled', exclude: [] },
      tools: {},
      runtime: {},
    },
    agents: [{ id: 'main', enabled: true, profile: { name: 'Main' }, workspace: '~/.xopc/workspace/main' }],
  });
  return ConfigSchema.parse({});
}

describe('stripHtmlBoilerplate', () => {
  it('removes script, style, svg, noscript, and HTML comments', () => {
    const raw = htmlBody(
      '<script>evil()</script><style>.x{}</style><!--c--><noscript>n</noscript>' +
        '<svg><path /></svg><p>Hello</p>',
    );
    const out = stripHtmlBoilerplate(raw);
    expect(out).toContain('Hello');
    expect(out).not.toContain('evil');
    expect(out).not.toContain('.x{}');
    expect(out).not.toContain('noscript');
  });

  it('truncates at max raw length with marker', () => {
    const huge = 'y'.repeat(MAX_RAW_HTML_CHARS_FOR_WEB_EXTRACT + 50);
    const out = stripHtmlBoilerplate(huge);
    expect(out.endsWith('\n\n[...truncated]')).toBe(true);
    expect(out.length).toBe(MAX_RAW_HTML_CHARS_FOR_WEB_EXTRACT + '\n\n[...truncated]'.length);
  });
});

describe('web_fetch instruction extraction mode', () => {
  beforeEach(() => {
    vi.mocked(completeSimple).mockResolvedValue({
      content: [{ type: 'text', text: '## Extracted\n\nBody.' }],
    } as Awaited<ReturnType<typeof completeSimple>>);
  });

  afterEach(() => {
    vi.mocked(completeSimple).mockReset();
    vi.unstubAllGlobals();
  });

  it('returns friendly message when fetch fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('network down')),
    );
    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    const r = await tool.execute('1', { url: 'https://example.com/doc', instruction: 'extract summary' });
    expect((r.content[0] as { text: string }).text).toContain('Fetch error');
    expect((r.content[0] as { text: string }).text).toContain('network down');
    expect(r.details?.code).toBe('fetch_failed');
  });

  it('returns early when cleaned body is too short', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html><body>short</body></html>', {
        headers: { 'content-type': 'text/html' },
      })),
    );
    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    const r = await tool.execute('2', { url: 'https://example.com/tiny', instruction: 'extract body' });
    expect((r.content[0] as { text: string }).text).toContain('no extractable content');
    expect(vi.mocked(completeSimple)).not.toHaveBeenCalled();
  });

  it('passes instruction into the LLM user message', async () => {
    const longText = '<p>' + 'word '.repeat(80) + '</p>';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(htmlBody(longText), {
        headers: { 'content-type': 'text/html' },
      })),
    );
    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    await tool.execute('3', {
      url: 'https://example.com/p',
      instruction: 'pricing table only',
    });

    expect(completeSimple).toHaveBeenCalledTimes(1);
    const call = vi.mocked(completeSimple).mock.calls[0];
    const messages = (call[1] as { messages: Array<{ content: string }> }).messages;
    expect(messages[0]?.content).toContain('FOCUS: pricing table only');
  });

  it('uses param maxChars when provided', async () => {
    const longText = '<p>' + 'word '.repeat(80) + '</p>';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(htmlBody(longText), {
        headers: { 'content-type': 'text/html' },
      })),
    );
    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    await tool.execute('4', { url: 'https://example.com/q', instruction: 'summary', maxChars: 99 });
    expect(completeSimple).toHaveBeenCalled();
    const call = vi.mocked(completeSimple).mock.calls[0];
    expect(call[2]).toMatchObject({ maxTokens: expect.any(Number) });
    const messages = (call[1] as { messages: Array<{ content: string }> }).messages;
    expect(messages[0]?.content).toContain('Keep output under 99 characters');
  });

  it('truncates LLM output to maxChars', async () => {
    const longText = '<p>' + 'word '.repeat(80) + '</p>';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(htmlBody(longText), {
        headers: { 'content-type': 'text/html' },
      })),
    );
    const blob = 'Z'.repeat(500);
    vi.mocked(completeSimple).mockResolvedValue({
      content: [{ type: 'text', text: blob }],
    } as Awaited<ReturnType<typeof completeSimple>>);

    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    const r = await tool.execute('5', {
      url: 'https://example.com/long-out',
      instruction: 'extract all',
      maxChars: 120,
    });
    const text = (r.content[0] as { text: string }).text;
    expect(text.length).toBeLessThanOrEqual(120 + '\n\n[...output truncated to maxLength]'.length);
    expect(text).toContain('[...output truncated to maxLength]');
  });

  it('parses JSON responses as formatted text', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ a: 1 }), {
        headers: { 'content-type': 'application/json' },
      })),
    );
    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    await tool.execute('6', { url: 'https://example.com/api', instruction: 'extract keys' });
    expect(completeSimple).toHaveBeenCalled();
    const call = vi.mocked(completeSimple).mock.calls[0];
    const messages = (call[1] as { messages: Array<{ content: string }> }).messages;
    expect(messages[0]?.content).toContain('"a": 1');
  });

  it('uses chunked map-reduce extraction for large documents above threshold', async () => {
    const largePage = `<p>${'data '.repeat(45_000)}</p>`; // ~225k chars > 180k threshold
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(htmlBody(largePage), {
        headers: { 'content-type': 'text/html' },
      })),
    );
    const tool = createWebFetchTool({ getConfig: () => configWithGlobalModel() });
    const r = await tool.execute('7', { url: 'https://example.com/huge-doc', instruction: 'summarize' });
    expect(r.details?.extractedLength).toBeGreaterThan(0);
    // 3 chunks + 1 synthesis pass = 4 LLM calls
    expect(vi.mocked(completeSimple).mock.calls.length).toBe(4);
  });
});

describe('DEFAULT_WEB_EXTRACT_MAX_LENGTH', () => {
  it('matches design default', () => {
    expect(DEFAULT_WEB_EXTRACT_MAX_LENGTH).toBe(15_000);
  });
});
