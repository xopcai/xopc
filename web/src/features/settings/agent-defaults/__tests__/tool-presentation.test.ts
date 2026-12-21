import { describe, expect, it } from 'vitest';

import {
  compareToolIds,
  groupToolIds,
  KNOWN_GROUPED_TOOL_IDS,
  TOOL_GROUP_ORDER,
  toolGroup,
  toolGroupLabel,
} from '../tool-presentation';

describe('tool presentation grouping', () => {
  it('assigns every known built-in tool to an explicit non-other group and excludes retired execute_code', () => {
    expect(KNOWN_GROUPED_TOOL_IDS).toHaveLength(60);
    expect(KNOWN_GROUPED_TOOL_IDS).not.toContain('execute_code');
    expect(new Set(KNOWN_GROUPED_TOOL_IDS).size).toBe(KNOWN_GROUPED_TOOL_IDS.length);
    const ungrouped = KNOWN_GROUPED_TOOL_IDS.filter((id) => toolGroup(id) === 'other');
    expect(ungrouped).toEqual([]);
  });

  it('orders tools by TOOL_GROUP_ORDER and then alphabetically within each group', () => {
    const sorted = [...KNOWN_GROUPED_TOOL_IDS, 'custom_unknown_tool'].sort(compareToolIds);
    expect(sorted[sorted.length - 1]).toBe('custom_unknown_tool');
    expect(toolGroup('custom_unknown_tool')).toBe('other');

    for (let i = 1; i < sorted.length; i += 1) {
      const prevGroupIdx = TOOL_GROUP_ORDER.indexOf(toolGroup(sorted[i - 1]));
      const currGroupIdx = TOOL_GROUP_ORDER.indexOf(toolGroup(sorted[i]));
      expect(currGroupIdx).toBeGreaterThanOrEqual(prevGroupIdx);
    }
  });

  it('provides non-empty bilingual labels for every group', () => {
    for (const group of TOOL_GROUP_ORDER) {
      expect(toolGroupLabel(group, true).trim().length).toBeGreaterThan(0);
      expect(toolGroupLabel(group, false).trim().length).toBeGreaterThan(0);
    }
  });

  it('groups sorted tool IDs into contiguous sections for sticky group headers', () => {
    const sorted = ['browser', 'read_file', 'find', 'device_use'].sort(compareToolIds);
    expect(groupToolIds(sorted)).toEqual([
      { group: 'read', ids: ['find', 'read_file'] },
      { group: 'devices', ids: ['browser', 'device_use'] },
    ]);
  });
});
