import { searchHttpError } from '../errors.js';
import { DEFAULT_HTML_SEARCH_TIMEOUT_MS, mergeAbortWithTimeout } from '../http.js';
import type { SearchOptions, SearchProvider, SearchResult } from '../types.js';

const ARXIV_API_ENDPOINT = 'https://export.arxiv.org/api/query';

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function cleanWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function parseArxivAtomFeed(xml: string, max: number): SearchResult[] {
  const out: SearchResult[] = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
  let match: RegExpExecArray | null;
  while ((match = entryRe.exec(xml)) !== null && out.length < max) {
    const entry = match[1]!;
    const idMatch = /<id>([\s\S]*?)<\/id>/i.exec(entry);
    const titleMatch = /<title>([\s\S]*?)<\/title>/i.exec(entry);
    const summaryMatch = /<summary>([\s\S]*?)<\/summary>/i.exec(entry);
    const publishedMatch = /<published>([\s\S]*?)<\/published>/i.exec(entry);
    const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi)]
      .map((m) => cleanWhitespace(decodeXmlEntities(m[1] ?? '')))
      .filter(Boolean);

    const url = cleanWhitespace(decodeXmlEntities(idMatch?.[1] ?? ''));
    const title = cleanWhitespace(decodeXmlEntities(titleMatch?.[1] ?? ''));
    if (!url || !title) continue;

    const abstractText = cleanWhitespace(decodeXmlEntities(summaryMatch?.[1] ?? ''));
    const authorLine = authors.length > 0
      ? `Authors: ${authors.slice(0, 5).join(', ')}${authors.length > 5 ? ' et al.' : ''}. `
      : '';
    const description = `${authorLine}${abstractText}`.slice(0, 1200);
    const publishedAt = cleanWhitespace(publishedMatch?.[1] ?? '') || undefined;

    out.push({
      title,
      url,
      description,
      source: 'arxiv',
      ...(publishedAt ? { publishedAt } : {}),
    });
  }
  return out;
}

/** Zero-key primary academic search provider backed by the public arXiv Atom API. */
export class AcademicProvider implements SearchProvider {
  readonly name = 'arxiv';

  isAvailable(): boolean {
    return true;
  }

  async search(query: string, count: number, signal?: AbortSignal, options?: SearchOptions): Promise<SearchResult[]> {
    const url = new URL(ARXIV_API_ENDPOINT);
    url.searchParams.set('search_query', `all:${query.trim()}`);
    url.searchParams.set('start', '0');
    url.searchParams.set('max_results', String(Math.max(1, Math.min(20, count))));
    url.searchParams.set('sortBy', options?.timeRange ? 'submittedDate' : 'relevance');
    url.searchParams.set('sortOrder', 'descending');

    const merged = mergeAbortWithTimeout(signal, DEFAULT_HTML_SEARCH_TIMEOUT_MS);
    const response = await fetch(url.toString(), {
      signal: merged,
      headers: {
        Accept: 'application/atom+xml,application/xml,text/xml',
        'User-Agent': 'xopc/1.0 (academic-research)',
      },
    });
    if (!response.ok) {
      throw searchHttpError(response);
    }
    const xml = await response.text();
    const results = parseArxivAtomFeed(xml, count);
    if (!options?.timeRange) return results;

    const nowMs = Date.now();
    const windowMs: Record<NonNullable<SearchOptions['timeRange']>, number> = {
      day: 2 * 86_400_000,
      week: 8 * 86_400_000,
      month: 32 * 86_400_000,
      year: 366 * 86_400_000,
    };
    const cutoff = nowMs - windowMs[options.timeRange];
    const filtered = results.filter((item) => {
      const ts = item.publishedAt ? Date.parse(item.publishedAt) : NaN;
      return !Number.isFinite(ts) || ts >= cutoff;
    });
    return filtered.length > 0 ? filtered : results;
  }
}
