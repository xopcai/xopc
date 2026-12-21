import { matchPinyin } from './pinyin';
import type { GlobalHit } from './types';

function normalize(s: string): string {
  return s.normalize('NFKC').trim().toLowerCase();
}

function isBoundary(text: string, index: number): boolean {
  if (index <= 0) return true;
  const prev = text[index - 1];
  return prev === ' ' || prev === '-' || prev === '_' || prev === '/' || prev === '.' || prev === ':';
}

function subsequenceMatch(haystack: string, query: string): { rank: number; indices: number[] } | null {
  if (query.length < 2 || query.length > 32 || haystack.length > 160) return null;
  // Require at least one ASCII letter/digit so unrelated CJK characters scattered across a sentence don't fuzzy-match.
  if (!/[a-z0-9]/.test(query)) return null;
  let qi = 0;
  let first = -1;
  let last = -1;
  let boundaryHits = 0;
  let consecutive = 0;
  let prevIdx = -2;
  const indices: number[] = [];
  for (let hi = 0; hi < haystack.length && qi < query.length; hi += 1) {
    if (haystack[hi] === query[qi]) {
      if (first < 0) first = hi;
      last = hi;
      if (isBoundary(haystack, hi)) boundaryHits += 1;
      if (hi === prevIdx + 1) consecutive += 1;
      prevIdx = hi;
      indices.push(hi);
      qi += 1;
    }
  }
  if (qi < query.length) return null;
  const span = last - first + 1;
  const isAcronym = boundaryHits >= Math.max(2, query.length - 1);
  if (!isAcronym && span > query.length * 4) return null;
  const densityPenalty = Math.min(0.6, (span - query.length) * 0.02);
  const bonus = Math.min(0.35, boundaryHits * 0.08 + consecutive * 0.03);
  return { rank: 3.2 + densityPenalty - bonus, indices };
}

/**
 * Lower is better, `null` is no match.
 * Supports exact, prefix, contiguous substring, multi-token AND, Chinese Pinyin (full + initials),
 * and tight acronym/subsequence matches.
 */
export function textMatchRank(haystack: string, query: string): number | null {
  const h = normalize(haystack);
  const q = normalize(query);
  if (!q) return 0;
  if (!h) return null;
  if (h === q) return 0;
  if (h.startsWith(q)) return 1;
  const idx = h.indexOf(q);
  if (idx >= 0) return 2 + Math.min(idx, 50) / 100; // earlier occurrences slightly better

  // Multi-word AND match: e.g. "gateway port" matching "HTTP gateway listen port"
  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    let firstIdx = Infinity;
    let allFound = true;
    for (const part of parts) {
      const pIdx = h.indexOf(part);
      if (pIdx < 0) {
        allFound = false;
        break;
      }
      if (pIdx < firstIdx) firstIdx = pIdx;
    }
    if (allFound) {
      return 2.6 + Math.min(firstIdx, 50) / 200;
    }
  }

  // Pinyin matching for Chinese titles/labels (e.g. "sz" / "shezhi" -> "设置")
  const pyMatch = matchPinyin(haystack, q);
  if (pyMatch) return pyMatch.rank;

  const sub = subsequenceMatch(h, q);
  return sub ? sub.rank : null;
}

/**
 * Compute sorted character indices in `text` that match `query` (for UI `<mark>` highlighting).
 * Supports contiguous substrings, multi-token matches, Pinyin matches, and fuzzy subsequences.
 */
export function computeMatchIndices(text: string, rawQuery: string): number[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q || !text) return [];
  const lower = text.toLowerCase();

  const directIdx = lower.indexOf(q);
  if (directIdx >= 0) {
    const out: number[] = [];
    for (let i = directIdx; i < directIdx + q.length; i += 1) out.push(i);
    return out;
  }

  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    const matched = new Set<number>();
    for (const part of parts) {
      const idx = lower.indexOf(part);
      if (idx >= 0) {
        for (let i = idx; i < idx + part.length; i += 1) matched.add(i);
      }
    }
    if (matched.size > 0) return [...matched].sort((a, b) => a - b);
  }

  const pyMatch = matchPinyin(text, q);
  if (pyMatch) return pyMatch.indices;

  const sub = subsequenceMatch(lower, q);
  return sub ? sub.indices : [];
}

export function hitRank(hit: Omit<GlobalHit, 'rank'>, query: string): number | null {
  const q = query.trim();
  if (!q) return 0;

  const fields: Array<{ text: string; weight: number }> = [
    { text: hit.title, weight: 1 },
    { text: hit.subtitle ?? '', weight: 1.75 },
  ];
  for (const k of hit.keywords ?? []) {
    fields.push({ text: k, weight: 1.25 });
  }

  let best: number | null = null;
  for (const f of fields) {
    const r = textMatchRank(f.text, q);
    if (r === null) continue;
    const weighted = r * f.weight;
    best = best === null ? weighted : Math.min(best, weighted);
  }

  // Also allow multi-token queries to match across title + subtitle + keywords combined.
  if (best === null && q.includes(' ')) {
    const combined = [hit.title, hit.subtitle ?? '', ...(hit.keywords ?? [])].join(' ');
    const r = textMatchRank(combined, q);
    if (r !== null) best = r * 1.4;
  }

  if (best === null) return null;

  // Kind bias: when users type in Ctrl+K, they often want navigation/files/sessions first.
  const kindBias =
    hit.kind === 'route'
      ? -0.15
      : hit.kind === 'project' || hit.kind === 'task'
        ? -0.12
        : hit.kind === 'connector' || hit.kind === 'file'
          ? -0.1
          : hit.kind === 'calendar_event' || hit.kind === 'agent' || hit.kind === 'local_app'
            ? -0.08
            : hit.kind === 'automation'
              ? -0.06
              : hit.kind === 'session'
                ? -0.05
                : hit.kind === 'setting' || hit.kind === 'action'
                  ? -0.02
                  : 0;

  return Math.max(0, best + kindBias);
}

export function sortHits(hits: GlobalHit[]): GlobalHit[] {
  return hits.toSorted((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const groupA = a.groupLabel ?? '';
    const groupB = b.groupLabel ?? '';
    if (groupA !== groupB) return groupA.localeCompare(groupB);
    return a.title.localeCompare(b.title);
  });
}
