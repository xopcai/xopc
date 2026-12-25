/**
 * Prompt cache boundary — splits the system prompt into a stable prefix (cacheable
 * by providers like Anthropic) and a dynamic suffix (changes per turn/session).
 *
 * xopc uses a system-prompt-cache-boundary pattern.
 */

export const PROMPT_CACHE_BOUNDARY = '\n<!-- XOPC_CACHE_BOUNDARY -->\n';

/**
 * Strip the cache boundary marker from a prompt string.
 */
export function stripPromptCacheBoundary(text: string): string {
  return text.replaceAll(PROMPT_CACHE_BOUNDARY, '\n');
}

/**
 * Split a system prompt at the cache boundary.
 * Returns undefined if no boundary is found.
 */
export function splitPromptCacheBoundary(
  text: string,
): { stablePrefix: string; dynamicSuffix: string } | undefined {
  const boundaryIndex = text.indexOf(PROMPT_CACHE_BOUNDARY);
  if (boundaryIndex === -1) {
    return undefined;
  }
  return {
    stablePrefix: text.slice(0, boundaryIndex).trimEnd(),
    dynamicSuffix: text.slice(boundaryIndex + PROMPT_CACHE_BOUNDARY.length).trimStart(),
  };
}

/**
 * Normalize a prompt section for cache stability.
 * Trims trailing whitespace per line, normalizes line endings, trims overall.
 */
export function normalizePromptSection(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** Add stable content immediately before the cache boundary. */
export function appendStablePromptSection(systemPrompt: string, section: string): string {
  const normalizedSection = normalizePromptSection(section);
  if (!normalizedSection) return systemPrompt;

  const split = splitPromptCacheBoundary(systemPrompt);
  if (!split) {
    return [normalizePromptSection(systemPrompt), normalizedSection].filter(Boolean).join('\n\n');
  }

  const stablePrefix = [split.stablePrefix, normalizedSection].filter(Boolean).join('\n\n');
  return split.dynamicSuffix
    ? `${stablePrefix}${PROMPT_CACHE_BOUNDARY}${split.dynamicSuffix}`
    : `${stablePrefix}${PROMPT_CACHE_BOUNDARY}`;
}

/** Add per-turn context after the cache boundary so the stable prefix remains reusable. */
export function appendDynamicPromptSection(systemPrompt: string, section: string): string {
  const normalizedSection = normalizePromptSection(section);
  if (!normalizedSection) return systemPrompt;

  const split = splitPromptCacheBoundary(systemPrompt);
  if (!split) {
    const stable = normalizePromptSection(systemPrompt);
    return `${stable}${PROMPT_CACHE_BOUNDARY}${normalizedSection}`;
  }
  const dynamicSuffix = [split.dynamicSuffix, normalizedSection].filter(Boolean).join('\n\n');
  return `${split.stablePrefix}${PROMPT_CACHE_BOUNDARY}${dynamicSuffix}`;
}

const PI_STABLE_SECTION_RE = /(?:^|\n\n)(<(cwd|mcp_servers)>\n[\s\S]*?\n<\/\2>)(?=$|\n\n)/g;

/**
 * pi-coding-agent appends structured sections such as `<cwd>` and `<mcp_servers>` after the
 * host preamble (which already ends with `PROMPT_CACHE_BOUNDARY + dynamicSuffix`). Relocate
 * those session-stable sections back before `PROMPT_CACHE_BOUNDARY` so they stay KV-cached.
 */
export function relocateStablePiSectionsBeforeCacheBoundary(systemPrompt: string): string {
  const split = splitPromptCacheBoundary(systemPrompt);
  if (!split || !split.dynamicSuffix) return systemPrompt;

  const relocated: string[] = [];
  const remainingDynamic = split.dynamicSuffix
    .replace(PI_STABLE_SECTION_RE, (_match, block: string) => {
      relocated.push(block.trim());
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (relocated.length === 0) return systemPrompt;

  const stablePrefix = [split.stablePrefix, ...relocated].filter(Boolean).join('\n\n');
  return remainingDynamic
    ? `${stablePrefix}${PROMPT_CACHE_BOUNDARY}${remainingDynamic}`
    : `${stablePrefix}${PROMPT_CACHE_BOUNDARY}`;
}
