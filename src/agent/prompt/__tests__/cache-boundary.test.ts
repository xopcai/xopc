import { describe, expect, it } from 'vitest';

import {
  appendDynamicPromptSection,
  PROMPT_CACHE_BOUNDARY,
  relocateStablePiSectionsBeforeCacheBoundary,
  splitPromptCacheBoundary,
} from '../cache-boundary.js';

describe('prompt cache boundary', () => {
  it('places per-turn context after the stable cache prefix', () => {
    const prompt = `stable${PROMPT_CACHE_BOUNDARY}existing dynamic`;
    const result = appendDynamicPromptSection(prompt, 'recalled memory');

    expect(splitPromptCacheBoundary(result)).toEqual({
      stablePrefix: 'stable',
      dynamicSuffix: 'existing dynamic\n\nrecalled memory',
    });
  });

  it('creates a boundary when a prompt has no dynamic section yet', () => {
    expect(appendDynamicPromptSection('stable', 'memory'))
      .toBe(`stable${PROMPT_CACHE_BOUNDARY}memory`);
  });

  it('relocates pi-appended <cwd> and <mcp_servers> blocks back before the cache boundary', () => {
    const piRendered = [
      `stable${PROMPT_CACHE_BOUNDARY}per-turn dynamic`,
      '<cwd>\n/workspace/app\n</cwd>',
      '<mcp_servers>\nMCP servers...\n</mcp_servers>',
    ].join('\n\n');
    const relocated = relocateStablePiSectionsBeforeCacheBoundary(piRendered);
    const split = splitPromptCacheBoundary(relocated)!;
    expect(split.stablePrefix).toContain('stable');
    expect(split.stablePrefix).toContain('<cwd>\n/workspace/app\n</cwd>');
    expect(split.stablePrefix).toContain('<mcp_servers>\nMCP servers...\n</mcp_servers>');
    expect(split.dynamicSuffix).toBe('per-turn dynamic');
  });
});
