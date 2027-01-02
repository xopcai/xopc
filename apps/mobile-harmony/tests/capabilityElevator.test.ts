import { describe, expect, it } from 'vitest';

import {
  buildAgentStoreElevatorSections,
  buildConnectionElevatorSections,
  buildSkillStoreElevatorSections,
  resolveElevatorActiveSection,
} from '../entry/src/main/ets/viewmodel/capabilityElevator.ets';
import type { XopcCapabilityItem } from '../entry/src/main/ets/repository/capabilitiesRepository';
import type { StoreAgentCatalogItem } from '../entry/src/main/ets/repository/agentStore';

describe('capability elevator navigation (HarmonyOS)', () => {
  it('groups installed connectors first and keeps custom category last', () => {
    const items: XopcCapabilityItem[] = [
      { id: 'custom-mcp', name: 'Custom MCP', group: 'available', storeCategory: 'custom', storeCategoryLabel: '其他' },
      { id: 'docs-1', name: '腾讯文档', group: 'available', storeCategory: 'docs', storeCategoryLabel: '知识文档' },
      { id: 'prod-1', name: '滴答清单', group: 'available', storeCategory: 'productivity', storeCategoryLabel: '效率工具' },
      { id: 'docs-2', name: '扫描全能王', group: 'available', storeCategory: 'docs', storeCategoryLabel: '知识文档' },
      { id: 'gmail', name: 'Gmail', group: 'connected', storeCategory: 'productivity', storeCategoryLabel: '效率工具' },
      { id: 'slack', name: 'Slack', group: 'attention', storeCategory: 'productivity', storeCategoryLabel: '效率工具' },
      { id: 'legacy', name: 'Legacy', group: 'available' },
    ];

    const sections = buildConnectionElevatorSections(items, true, '我的应用', '其他');
    expect(sections.map((section) => section.id)).toEqual(['mine', 'docs', 'productivity', 'custom']);
    expect(sections[0]?.items.map((item) => item.id)).toEqual(['slack', 'gmail']);
    expect(sections[1]?.items.map((item) => item.id)).toEqual(['docs-1', 'docs-2']);
    expect(sections[2]?.items.map((item) => item.id)).toEqual(['prod-1']);
    expect(sections[3]?.items.map((item) => item.id)).toEqual(['custom-mcp', 'legacy']);
  });

  it('returns empty sections for legacy catalogs without storeCategory', () => {
    const legacy: XopcCapabilityItem[] = [
      { id: 'gmail', name: 'Gmail', group: 'available' },
      { id: 'github', name: 'GitHub', group: 'connected' },
    ];
    expect(buildConnectionElevatorSections(legacy, true, 'My apps', 'Other')).toEqual([]);
  });

  it('groups skill store items by canonical store category order and appends extras', () => {
    const categories = [
      { id: 'agents', label: 'AI 智能体' },
      { id: 'ops', label: '商业运营' },
      { id: 'content', label: '内容创作' },
    ];
    const items: XopcCapabilityItem[] = [
      { id: 's-content', name: '写作', group: 'available', storeCategory: 'content', storeCategoryLabel: '内容创作' },
      { id: 's-agents', name: '智能体', group: 'available', storeCategory: 'agents', storeCategoryLabel: 'AI 智能体' },
      { id: 's-extra', name: '扩展', group: 'available', storeCategory: 'extra', storeCategoryLabel: '扩展分类' },
      { id: 's-none', name: '未分类', group: 'available' },
    ];

    const sections = buildSkillStoreElevatorSections(items, categories, '其他');
    expect(sections.map((section) => section.id)).toEqual(['agents', 'content', 'extra', 'custom']);
    expect(sections.map((section) => section.title)).toEqual(['AI 智能体', '内容创作', '扩展分类', '其他']);
  });

  it('resolves active section across top, middle, bottom, and short non-scrollable lists', () => {
    const ids = ['docs', 'productivity', 'design', 'device'];
    const starts = new Map<string, number>([
      ['docs', 1],
      ['productivity', 5],
      ['design', 10],
      ['device', 15],
    ]);

    expect(resolveElevatorActiveSection(ids, starts, 0, 4, 20)).toBe('docs');
    expect(resolveElevatorActiveSection(ids, starts, 7, 11, 20)).toBe('productivity');
    expect(resolveElevatorActiveSection(ids, starts, 12, 19, 20)).toBe('device');
    expect(resolveElevatorActiveSection(ids, starts, 0, 3, 4)).toBe('docs');
  });

  it('groups agent store items by canonical category order and appends extras', () => {
    const categories = [
      { id: 'engineering', label: '工程研发' },
      { id: 'research', label: '研究分析' },
      { id: 'personal', label: '个人助理' },
    ];
    const makeItem = (name: string, categoryId: string): StoreAgentCatalogItem => ({
      id: name,
      name,
      title: name,
      description: '',
      categoryId,
      iconUrl: '',
      emoji: '',
      version: '1.0.0',
      downloads: 10,
      author: 'xopcai',
      verified: true,
      installed: false,
      installedAgentId: '',
      oneJob: '',
      antiJobs: [],
      playbooks: [],
      routines: [],
    });

    const sections = buildAgentStoreElevatorSections(
      [
        makeItem('daily-briefing', 'personal'),
        makeItem('pr-reviewer', 'engineering'),
        makeItem('legal-helper', 'legal'),
        makeItem('uncat', ''),
      ],
      categories,
      '其他',
    );
    expect(sections.map((section) => section.id)).toEqual(['engineering', 'personal', 'legal', 'custom']);
    expect(sections.map((section) => section.title)).toEqual(['工程研发', '个人助理', 'legal', '其他']);
    expect(sections[0]?.items.map((item) => item.name)).toEqual(['pr-reviewer']);
    expect(sections[1]?.items.map((item) => item.name)).toEqual(['daily-briefing']);
  });
});
