// Web search and fetch tools
import { Type } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';

import { createLogger } from '../../utils/logger.js';
import type { Config } from '../../config/schema.js';
import { extractDocumentText } from '../../document-understanding/extract.js';
import { classifySearchError, searchFailureInfo, SearchError } from './search/errors.js';
import type { SearchDepth, SearchOptions, SearchRequest, SearchResponse, SearchTimeRange, SearchTopic } from './search/types.js';
import { SearchProviderRegistry } from './search/registry.js';
import { resolveWebSearchConfig } from './search/resolve-config.js';
import { sanitizeSearchInfo } from './search/search-info.js';
import { fetchPublicResponse } from './fetch-text.js';
import { buildSetupRecoveryHint } from '../../self-config/recovery.js';
import {
  DEFAULT_WEB_EXTRACT_MAX_LENGTH,
  extractWithLlm,
  MAX_WEB_EXTRACT_CONTENT_SIZE,
  stripHtmlBoilerplate,
} from './web-extract.js';

const log = createLogger('WebFetch');

// =============================================================================
// Web Search Tool
// =============================================================================
const WebSearchSchema = Type.Object({
  query: Type.String({ description: 'The search query' }),
  count: Type.Optional(Type.Number({ description: 'Number of results (default: from config, usually 5; max 20)' })),
  timeRange: Type.Optional(Type.Union([
    Type.Literal('day'),
    Type.Literal('week'),
    Type.Literal('month'),
    Type.Literal('year'),
  ], { description: 'Optional recency filter for time-sensitive research.' })),
  topic: Type.Optional(Type.Union([
    Type.Literal('general'),
    Type.Literal('news'),
    Type.Literal('academic'),
    Type.Literal('finance'),
  ], { description: 'Optional search domain focus. "academic" prioritizes primary arXiv papers before web fallback.' })),
  depth: Type.Optional(Type.Union([
    Type.Literal('basic'),
    Type.Literal('advanced'),
  ], { description: 'Optional retrieval depth when supported by the provider (e.g. Tavily advanced).' })),
  includeDomains: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
    maxItems: 10,
    description: 'Restrict results to these domains (e.g. ["sec.gov", "docs.python.org"]).',
  })),
  excludeDomains: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
    maxItems: 10,
    description: 'Exclude results from these domains.',
  })),
});

function formatSearchResults(
  results: Array<{ title: string; url: string; description: string; publishedAt?: string }>,
): string {
  return results
    .map(
      (r, i) =>
        `${i + 1}. ${r.title}${r.publishedAt ? ` [${r.publishedAt}]` : ''}\n   ${r.url}\n   ${r.description ? `${r.description}` : ''}`,
    )
    .join('\n\n');
}

type WebSearchParams = {
  query: string;
  count?: number;
  timeRange?: SearchTimeRange;
  topic?: SearchTopic;
  depth?: SearchDepth;
  includeDomains?: string[];
  excludeDomains?: string[];
};

function normalizeSearchOptions(params: WebSearchParams): SearchOptions | undefined {
  const includeDomains = params.includeDomains?.map((d) => d.trim()).filter(Boolean);
  const excludeDomains = params.excludeDomains?.map((d) => d.trim()).filter(Boolean);
  const options: SearchOptions = {
    ...(params.timeRange ? { timeRange: params.timeRange } : {}),
    ...(params.topic && params.topic !== 'general' ? { topic: params.topic } : {}),
    ...(params.depth && params.depth !== 'basic' ? { depth: params.depth } : {}),
    ...(includeDomains?.length ? { includeDomains } : {}),
    ...(excludeDomains?.length ? { excludeDomains } : {}),
  };
  return Object.keys(options).length > 0 ? options : undefined;
}

export interface WebSearchBatchTool extends AgentTool {
  executeSearchBatch(requests: Array<{ id: string; query: string; count?: number; options?: SearchOptions }>, signal?: AbortSignal,
    authorize?: () => void): Promise<{ items: Array<{ id: string; result: AgentToolResult<any> }>; sourceRequests: number }>;
}

function searchToolResult(query: string, count: number, response: SearchResponse): AgentToolResult<any> {
  return { content: [{ type: 'text', text: response.results.length ? formatSearchResults(response.results) : 'No results found.' }],
    details: { results: response.results, provider: response.provider, query, count, cached: response.cached ?? false, capturedAt: response.capturedAt,
      searchInfo: sanitizeSearchInfo({ ...response.metadata, provider: response.provider, cached: response.cached ?? false, capturedAt: response.capturedAt }) } };
}

function searchToolError(query: string, count: number, error: unknown, signal?: AbortSignal): AgentToolResult<any> {
  const failure = classifySearchError(error, signal);
  const setupRecovery = failure.kind === 'permission_denied' || /api[_ -]?key|not configured|unconfigured|provider/i.test(failure.message)
    ? buildSetupRecoveryHint({
        scene: 'web_search',
        reason: failure.message,
        resumeObjective: query,
      })
    : undefined;
  return { content: [{ type: 'text', text: setupRecovery ? `Search error (${failure.kind}): ${failure.message}\n${setupRecovery.nextAction}` : `Search error (${failure.kind}): ${failure.message}` }],
    details: { query, count, results: [], error: failure.message, failure: searchFailureInfo(failure), status: failure.kind === 'cancelled' ? 'cancelled' : 'failed', ...(setupRecovery ? { setupRecovery } : {}) } };
}

export function createWebSearchTool(getConfig: () => Config | undefined): WebSearchBatchTool {
  return {
    name: 'web_search',
    description: 'Search the web using authorized configured providers, academic arXiv search (topic="academic"), or region-aware HTML fallback. Supports timeRange, topic, depth, includeDomains, and excludeDomains filters. Research reuses recent successful queries; permission refusals are not bypassed.',
    parameters: WebSearchSchema, label: '🔍 Web Search', supportsParallel: true, idempotent: true,
    async execute(_id: string, params: WebSearchParams, signal?: AbortSignal): Promise<AgentToolResult<any>> {
      const cfg = resolveWebSearchConfig(getConfig()?.tools?.web);
      const registry = new SearchProviderRegistry(cfg);
      const count = Math.max(1, Math.min(20, Math.floor(params.count ?? cfg.maxResults ?? 5)));
      const options = normalizeSearchOptions(params);
      try {
        const response = await registry.search(params.query, count, signal, undefined, options);
        const result = searchToolResult(params.query, count, response);
        return { ...result, details: { ...result.details, sourceRequests: registry.sourceRequests } };
      } catch (error) {
        const result = searchToolError(params.query, count, error, signal);
        return { ...result, details: { ...result.details, sourceRequests: registry.sourceRequests } };
      }
    },
    // Host-only optimization: data_batch already exposes every individual read to approval policies.
    async executeSearchBatch(requests, signal, authorize = () => {}) {
      const cfg = resolveWebSearchConfig(getConfig()?.tools?.web);
      const registry = new SearchProviderRegistry(cfg);
      const inputs: SearchRequest[] = requests.map(request => ({ ...request,
        count: Math.max(1, Math.min(20, Math.floor(request.count ?? cfg.maxResults ?? 5))),
      }));
      const responses = await registry.searchBatch(inputs, signal, authorize);
      return { sourceRequests: registry.sourceRequests, items: responses.map(item => {
        const result = item.response ? searchToolResult(item.query, item.count, item.response) : searchToolError(item.query, item.count, new SearchError(item.error!), signal);
        return { id: item.id, result: { ...result, details: { ...result.details, fallback: item.fallback } } };
      }) };
    },
  } as WebSearchBatchTool;
}

// =============================================================================
// Web Fetch Tool
// =============================================================================
const WebFetchSchema = Type.Object({
  url: Type.String({ description: 'The URL to fetch (HTML, Markdown, JSON, plain text, or PDF)' }),
  instruction: Type.Optional(Type.String({
    description: 'Optional focused extraction instruction (e.g. "pricing table", "API auth docs"). Omit for fast zero-LLM readable Markdown; provide to run focused LLM extraction (with automatic map-reduce chunking for long pages).',
  })),
  maxChars: Type.Optional(Type.Number({ description: 'Maximum characters to return (default: 15000)' })),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: 'Character offset for continuing a previously truncated fetch (ignored when instruction is provided).' })),
});

function stripHtmlFallback(html: string): string {
  return html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeTableCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

type HtmlNodeLike = {
  nodeType: number;
  textContent: string | null;
  tagName?: string;
  childNodes?: Iterable<HtmlNodeLike>;
  children?: Iterable<HtmlNodeLike>;
  getAttribute?: (name: string) => string | null;
  querySelector?: (selector: string) => HtmlNodeLike | null;
  querySelectorAll?: (selector: string) => Iterable<HtmlNodeLike>;
};

function htmlFragmentToMarkdown(fragmentHtml: string, baseUrl: string, parseHTML: (html: string) => { document: unknown }): string {
  const { document } = parseHTML(`<div>${fragmentHtml}</div>`);
  const doc = document as HtmlNodeLike;
  const root = doc.querySelector?.('div') ?? doc;

  const renderInline = (node: HtmlNodeLike): string => {
    if (node.nodeType === 3) {
      return (node.textContent ?? '').replace(/\s+/g, ' ');
    }
    if (node.nodeType !== 1) return '';
    const tag = (node.tagName ?? '').toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript') return '';
    if (tag === 'br') return '\n';
    if (tag === 'code') {
      const text = (node.textContent ?? '').trim();
      return text ? `\`${text}\`` : '';
    }
    if (tag === 'a') {
      const label = [...(node.childNodes ?? [])].map(renderInline).join('').trim();
      const rawHref = node.getAttribute?.('href')?.trim();
      if (!label) return '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return label;
      try {
        const resolved = new URL(rawHref, baseUrl).href;
        return `[${label}](${resolved})`;
      } catch {
        return label;
      }
    }
    return [...(node.childNodes ?? [])].map(renderInline).join('');
  };

  const renderTable = (table: HtmlNodeLike): string => {
    const rows = [...(table.querySelectorAll?.('tr') ?? [])]
      .map((tr) => [...(tr.querySelectorAll?.('th, td') ?? [])].map((cell) => escapeTableCell(renderInline(cell))))
      .filter((cells) => cells.some(Boolean));
    if (rows.length === 0) return '';
    const cols = Math.max(...rows.map((r) => r.length));
    const pad = (r: string[]) => Array.from({ length: cols }, (_, i) => r[i] ?? '');
    const header = pad(rows[0]!);
    return [
      `| ${header.join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`,
      ...rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
    ].join('\n');
  };

  const blocks: string[] = [];
  const walk = (node: HtmlNodeLike): void => {
    if (node.nodeType === 3) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text) blocks.push(text);
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node.tagName ?? '').toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript') return;
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const text = renderInline(node).trim();
      if (text) blocks.push(`${'#'.repeat(level)} ${text}`);
      return;
    }
    if (tag === 'pre') {
      const code = (node.textContent ?? '').trim();
      if (code) blocks.push(`\`\`\`\n${code}\n\`\`\``);
      return;
    }
    if (tag === 'table') {
      const tableMd = renderTable(node);
      if (tableMd) blocks.push(tableMd);
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      const items = [...(node.children ?? [])]
        .filter((child) => (child.tagName ?? '').toLowerCase() === 'li')
        .map((li, idx) => {
          const text = renderInline(li).trim();
          if (!text) return '';
          return tag === 'ol' ? `${idx + 1}. ${text}` : `- ${text}`;
        })
        .filter(Boolean);
      if (items.length) blocks.push(items.join('\n'));
      return;
    }
    if (tag === 'blockquote') {
      const text = renderInline(node).trim();
      if (text) blocks.push(text.split('\n').map((line) => `> ${line}`).join('\n'));
      return;
    }
    if (tag === 'p') {
      const text = renderInline(node).trim();
      if (text) blocks.push(text);
      return;
    }
    for (const child of [...(node.childNodes ?? [])]) walk(child);
  };

  walk(root);
  return blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

export async function extractReadableText(html: string, pageUrl: string): Promise<string> {
  const { parseHTML } = await import('linkedom');
  const { Readability } = await import('@mozilla/readability');
  const { document } = parseHTML(html);
  const main = document.querySelector('main, [role="main"]');
  const paragraphs = [...(main?.querySelectorAll('p') ?? [])]
    .filter(element => !element.closest('nav, aside, footer, header'))
    .map(element => element.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    .filter(text => text.length >= 40 && text.length <= 2000);
  Object.defineProperty(document, 'documentURI', { value: pageUrl });
  const reader = new Readability(document);
  const article = reader.parse();
  const markdownBody = article?.content
    ? htmlFragmentToMarkdown(article.content, pageUrl, parseHTML)
    : '';
  const body = markdownBody || article?.textContent?.trim() || '';
  const titlePrefix = article?.title?.trim() && !body.includes(article.title.trim())
    ? `# ${article.title.trim()}`
    : '';
  // Readability can discard a short definition before longer reference sections. Preserve missing semantic main paragraphs.
  const normalized = body.replace(/\s+/g, ' ');
  const missing = [...new Set(paragraphs)].filter(paragraph => !normalized.includes(paragraph));
  return [titlePrefix, ...missing, body].filter(Boolean).join('\n\n');
}

type WebFetchParams = { url: string; instruction?: string; maxChars?: number; offset?: number };

export interface WebFetchDeps {
  getConfig: () => Config | undefined;
  getPrimaryModel?: () => Model<Api> | undefined;
}

function looksLikePdf(contentType: string, url: string, buffer: Buffer): boolean {
  if (/application\/pdf/i.test(contentType)) return true;
  if (/\.pdf(?:$|[?#])/i.test(url)) return true;
  return buffer.byteLength >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

export function createWebFetchTool(getConfigOrDeps: (() => Config | undefined) | WebFetchDeps): AgentTool {
  const deps: WebFetchDeps = typeof getConfigOrDeps === 'function'
    ? { getConfig: getConfigOrDeps }
    : getConfigOrDeps;
  return {
    name: 'web_fetch',
    description: 'Fetch readable Markdown from a URL (HTML via Readability + Markdown tables/headings/links; PDFs via PDF.js; plain text/JSON as-is) with offset pagination. Pass `instruction` for focused LLM extraction (with automatic map-reduce chunking for large documents).',
    parameters: WebFetchSchema,
    label: '🌐 Web Fetch',
    supportsParallel: true,
    idempotent: true,

    async execute(
      toolCallId: string,
      params: any,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<{}>> {
      try {
        const p = params as WebFetchParams;
        const cfg = deps.getConfig();
        const fetched = await fetchPublicResponse(p.url, cfg?.tools?.web?.blocklist, signal);
        const maxChars = Math.max(1, Math.floor(p.maxChars || DEFAULT_WEB_EXTRACT_MAX_LENGTH));
        const offset = Math.max(0, Math.floor(p.offset ?? 0));
        const contentType = fetched.contentType;
        const instruction = p.instruction?.trim();

        if (instruction) {
          let rawExtractSource: string;
          if (looksLikePdf(contentType, fetched.url, fetched.buffer)) {
            const pdf = await extractDocumentText({
              buffer: fetched.buffer,
              fileName: 'document.pdf',
              mimeType: 'application/pdf',
              maxChars: MAX_WEB_EXTRACT_CONTENT_SIZE,
            });
            if (!pdf.ok) throw new Error(pdf.reason);
            rawExtractSource = pdf.text;
          } else {
            const rawText = fetched.buffer.toString('utf8');
            if (contentType.includes('application/json')) {
              try {
                rawExtractSource = JSON.stringify(JSON.parse(rawText), null, 2);
              } catch {
                rawExtractSource = rawText;
              }
            } else {
              rawExtractSource = rawText;
            }
          }
          const cleaned = stripHtmlBoilerplate(rawExtractSource, MAX_WEB_EXTRACT_CONTENT_SIZE);
          const trimmed = cleaned.trim();
          const looksStructured = trimmed.startsWith('{') || trimmed.startsWith('[');
          if (trimmed.length < 100 && !looksStructured) {
            return {
              content: [{ type: 'text', text: `Page at ${fetched.url} appears to have no extractable content.` }],
              details: { url: fetched.url, extractedLength: 0, mode: 'extract' },
            };
          }
          const extracted = await extractWithLlm(
            cleaned,
            fetched.url,
            instruction,
            maxChars,
            cfg,
            signal,
            deps.getPrimaryModel?.(),
          );
          return {
            content: [{ type: 'text', text: extracted }],
            details: { url: fetched.url, extractedLength: extracted.length, mode: 'extract' },
          };
        }

        let fullText: string;
        if (looksLikePdf(contentType, fetched.url, fetched.buffer)) {
          const pdf = await extractDocumentText({
            buffer: fetched.buffer,
            fileName: 'document.pdf',
            mimeType: 'application/pdf',
            maxChars: 240_000,
          });
          if (!pdf.ok) {
            throw new Error(pdf.reason);
          }
          fullText = pdf.text;
        } else {
          const raw = fetched.buffer.toString('utf8');
          const looksHtml =
            /html|xml/i.test(contentType) || /^[\s\n]*</.test(raw.slice(0, Math.min(500, raw.length)));
          if (looksHtml) {
            try {
              fullText = await extractReadableText(raw, fetched.url);
              if (!fullText || fullText.length < 40) {
                fullText = stripHtmlFallback(raw);
              }
            } catch {
              fullText = stripHtmlFallback(raw);
            }
          } else {
            fullText = raw.trim();
          }
        }

        const totalChars = fullText.length;
        const slice = fullText.slice(offset, offset + maxChars);
        const nextOffset = offset + slice.length;
        const truncated = nextOffset < totalChars;
        const text = truncated
          ? `${slice}\n\n[truncated at ${nextOffset}/${totalChars} chars; call web_fetch(url=${JSON.stringify(fetched.url)}, offset=${nextOffset}) to continue]`
          : slice;

        return {
          content: [{ type: 'text', text }],
          details: {
            truncated,
            complete: !truncated && offset === 0,
            url: fetched.url,
            offset,
            totalChars,
            ...(truncated ? { nextOffset } : {}),
          },
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const code = signal?.aborted ? 'run_cancelled'
          : error instanceof Error && error.name === 'TimeoutError' ? 'tool_timeout' : 'fetch_failed';
        log.warn({ err: error, toolCallId, tool: 'web_fetch', phase: 'web_fetch_end',
          code, hostSignalAborted: signal?.aborted ?? false,
        }, `Web fetch failed (${code}): ${errorMessage}`);
        const blockedHint = /\bHTTP 403\b/i.test(errorMessage)
          ? '. This host blocked direct HTTP fetching (anti-bot/WAF). Do not retry other pages on the same blocked host with web_fetch; pivot to an alternative primary source (official blog, GitHub repo/API/raw markdown, docs mirror) or use delegate_subagent(mode="browser") if browser access is available.'
          : '';
        return {
          content: [
            {
              type: 'text',
              text: `Fetch error (${code}): ${errorMessage}${code === 'tool_timeout' ? '. This URL timed out; try another source or retry this request.' : blockedHint}`,
            },
          ],
          details: { error: errorMessage, code, retryable: code === 'tool_timeout', scope: 'tool' },
        };
      }
    },
  } as any;
}
