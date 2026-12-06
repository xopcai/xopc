import { describe, expect, it } from 'vitest';

import { sortToolsForPromptCache, sortToolsWithStablePrefix } from '../cache-stability.js';

describe('sortToolsForPromptCache', () => {
  it('sorts provider-visible tools deterministically without mutating the input', () => {
    const input = [
      { name: 'write', description: 'Write' },
      { name: 'read', description: 'Read B' },
      { name: 'read', description: 'Read A' },
    ];

    expect(sortToolsForPromptCache(input).map((tool) => tool.description)).toEqual([
      'Read A',
      'Read B',
      'Write',
    ]);
    expect(input[0]?.name).toBe('write');
  });

  it('keeps dynamic mcp__* and device__* tools appended at the tail in activation order', () => {
    const firstTurn = sortToolsForPromptCache([
      { name: 'write_file', description: 'Write' },
      { name: 'mcp__github__list_issues', description: 'List issues' },
      { name: 'read_file', description: 'Read' },
    ]);
    const secondTurn = sortToolsForPromptCache([
      ...firstTurn,
      { name: 'mcp__airtable__query', description: 'Query table' },
    ]);

    expect(firstTurn.map(t => t.name)).toEqual(['read_file', 'write_file', 'mcp__github__list_issues']);
    // Appending mcp__airtable__query must not shift mcp__github__list_issues or core tools earlier.
    expect(secondTurn.map(t => t.name)).toEqual([
      'read_file',
      'write_file',
      'mcp__github__list_issues',
      'mcp__airtable__query',
    ]);
  });

  it('supports explicit dynamic tool sets in sortToolsWithStablePrefix', () => {
    const ordered = sortToolsWithStablePrefix(
      [
        { name: 'write_file', description: 'Write' },
        { name: 'browser_use', description: 'Browser' },
        { name: 'read_file', description: 'Read' },
      ],
      new Set(['browser_use']),
    );
    expect(ordered.map(t => t.name)).toEqual(['read_file', 'write_file', 'browser_use']);
  });
});
