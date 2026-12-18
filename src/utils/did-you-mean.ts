/**
 * Lightweight Levenshtein-based "did you mean" matcher for CLI flags,
 * `xopc_use` modes/commands/args, and MCP tool names.
 */

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        prev[j]! + 1,
        curr[j - 1]! + 1,
        prev[j - 1]! + cost,
      );
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[b.length]!;
}

export function suggestClosest(
  input: string,
  candidates: Iterable<string>,
  options: { maxSuggestions?: number; maxDistance?: number } = {},
): string[] {
  const needle = input.trim().toLowerCase();
  if (!needle || needle.length > 128) return [];
  const maxSuggestions = options.maxSuggestions ?? 3;
  const maxDistance = options.maxDistance ?? Math.max(2, Math.floor(needle.length * 0.45));

  const scored: Array<{ candidate: string; score: number }> = [];
  const seen = new Set<string>();

  for (const raw of candidates) {
    if (!raw || raw.length > 256 || seen.has(raw)) continue;
    seen.add(raw);
    const norm = raw.toLowerCase();
    if (norm === needle) return [raw];

    // Prefer prefix/substring matches heavily when typing partial command names
    if (norm.startsWith(needle) || needle.startsWith(norm)) {
      scored.push({ candidate: raw, score: 0.5 + Math.abs(norm.length - needle.length) * 0.05 });
      continue;
    }
    if (Math.abs(needle.length - norm.length) <= maxDistance) {
      const dist = levenshteinDistance(needle, norm);
      if (dist <= maxDistance) {
        scored.push({ candidate: raw, score: dist });
        continue;
      }
    }
    if (norm.includes(needle) || needle.includes(norm)) {
      scored.push({ candidate: raw, score: maxDistance + 0.5 });
    }
  }

  scored.sort((a, b) => a.score - b.score || a.candidate.localeCompare(b.candidate));
  return scored.slice(0, maxSuggestions).map((entry) => entry.candidate);
}

export function formatDidYouMean(input: string, candidates: Iterable<string>): string | undefined {
  const suggestions = suggestClosest(input, candidates);
  if (suggestions.length === 0) return undefined;
  return `Did you mean: ${suggestions.join(', ')}?`;
}
