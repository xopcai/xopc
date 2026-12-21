/** Quote a user query for FTS5 phrase/prefix-safe matching. */
export function escapeFts5Query(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  return `"${trimmed.replace(/"/g, '""')}"`;
}

const FTS_SEARCH_STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'can', 'did', 'do', 'does', 'for', 'how', 'i', 'in', 'is',
  'it', 'me', 'my', 'of', 'on', 'or', 'the', 'to', 'was', 'what', 'when', 'where',
  'which', 'who', 'why', 'with', 'you', 'your',
]);

/** Build a syntax-safe, recall-oriented query for natural-language memory search. */
export function sessionSearchTerms(raw: string): string[] {
  const terms = raw
    .normalize('NFKC')
    .match(/[\p{L}\p{N}_]+/gu)
    ?.map((term) => term.toLowerCase())
    .filter((term) => term.length > 1 && !FTS_SEARCH_STOP_WORDS.has(term));
  return [...new Set(terms?.length ? terms : [raw.trim()])].slice(0, 12);
}

export function buildFts5SearchQuery(raw: string): string {
  return sessionSearchTerms(raw).map(escapeFts5Query).join(' OR ');
}

/** unicode61 does not split Han words; use literal substrings for those terms. */
export function sessionHanSearchTerms(raw: string): string[] {
  return sessionSearchTerms(raw).filter(term => /\p{Script=Han}/u.test(term));
}

export function escapeSqlLike(raw: string): string {
  return raw.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

/** Normalize FTS5 BM25 ranks, where a more-negative rank is a better match. */
export function fts5RankToScore(rank: number, bestRank: number, worstRank: number): number {
  if (![rank, bestRank, worstRank].every(Number.isFinite)) return 0;
  if (bestRank === worstRank) return 0.75;
  const normalized = (worstRank - rank) / (worstRank - bestRank);
  return 0.5 + 0.5 * Math.max(0, Math.min(1, normalized));
}

const GLOBAL_SEARCH_HAN_RE = /^\p{Script=Han}+$/u;
const GLOBAL_SEARCH_TOKEN_RE = /[\p{L}\p{N}_]+/gu;

/**
 * Extract normalized word tokens for global search (preserving single-char CJK
 * and splitting punctuation like hyphens into separate tokens).
 */
export function globalSearchTokens(raw: string): string[] {
  const normalized = raw.normalize('NFKC').toLowerCase().trim();
  if (!normalized) return [];
  const matches = normalized.match(GLOBAL_SEARCH_TOKEN_RE);
  if (!matches?.length) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of matches) {
    if (seen.has(token)) continue;
    seen.add(token);
    unique.push(token);
    if (unique.length >= 10) break;
  }
  return unique;
}

/**
 * Build a syntax-safe FTS5 query against `xopc_memory_search_text(...)` indexed
 * `unicode61` virtual tables (`global_search_fts`, `transcript_search_fts`).
 *
 * - Han tokens: 1-char exact unigram, 2-char exact bigram, 3+-char overlapping bigrams joined with AND.
 * - Non-Han tokens: prefix wildcard `"token"*` so incremental typing matches immediately.
 */
export function buildGlobalSearchFtsQuery(raw: string, mode: 'and' | 'or' = 'and'): string {
  const tokens = globalSearchTokens(raw);
  if (tokens.length === 0) return '';

  const clauses: string[] = [];
  for (const token of tokens) {
    if (GLOBAL_SEARCH_HAN_RE.test(token)) {
      const chars = Array.from(token);
      if (chars.length === 1) {
        clauses.push(escapeFts5Query(token));
      } else {
        const bigrams: string[] = [];
        for (let i = 0; i < chars.length - 1 && bigrams.length < 12; i += 1) {
          bigrams.push(escapeFts5Query(chars[i]! + chars[i + 1]!));
        }
        const uniqueBigrams = [...new Set(bigrams)];
        clauses.push(uniqueBigrams.length === 1 ? uniqueBigrams[0]! : `(${uniqueBigrams.join(' AND ')})`);
      }
    } else {
      clauses.push(`${escapeFts5Query(token)}*`);
    }
  }

  return clauses.join(mode === 'and' ? ' AND ' : ' OR ');
}

/**
 * Build a syntax-safe FTS5 query for `tokenize='trigram'` virtual tables.
 * SQLite trigram FTS5 only indexes substrings of length >= 3 Unicode characters.
 */
export function buildTrigramSearchQuery(raw: string): string {
  const tokens = globalSearchTokens(raw).filter((token) => Array.from(token).length >= 3);
  if (tokens.length === 0) return '';
  return tokens.slice(0, 6).map(escapeFts5Query).join(' AND ');
}
