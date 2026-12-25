import { describe, expect, it } from 'vitest';

import type { ChatSkillEntry } from '@/features/chat/palette/command-palette-api';
import {
  filterScheduleSkills,
  insertSkillTokenInWire,
  mapAvailableScheduleSkills,
  mapExternalScheduleSkills,
} from '../schedule-skill-prompt-input';

const SAMPLE_SKILLS: ChatSkillEntry[] = [
  {
    name: 'pr-followup',
    description: 'Check PR review comments and push fixes',
    localizations: {
      'zh-CN': {
        displayName: 'PR 跟进',
        description: '检查 PR 评论并自动修复',
      },
    },
    enabled: true,
    availableForCurrentAgent: true,
    unavailableReason: null,
  },
  {
    name: 'ci-monitor',
    description: 'Inspect CI workflow failures',
    enabled: true,
    availableForCurrentAgent: true,
    unavailableReason: null,
  },
  {
    name: 'disabled-skill',
    description: 'Should not appear',
    enabled: false,
    availableForCurrentAgent: true,
    unavailableReason: 'disabled',
  },
  {
    name: 'denied-skill',
    description: 'Not allowed for agent',
    enabled: true,
    availableForCurrentAgent: false,
    unavailableReason: 'agent-denied',
  },
];

describe('schedule-skill-prompt-input helpers', () => {
  it('maps only enabled & available skills with localized display names', () => {
    const zhOptions = mapAvailableScheduleSkills(SAMPLE_SKILLS, 'zh');
    expect(zhOptions.map((item) => item.canonicalName)).toEqual(['pr-followup', 'ci-monitor']);
    expect(zhOptions[0]?.displayName).toBe('PR 跟进');
    expect(zhOptions[0]?.description).toBe('检查 PR 评论并自动修复');

    const enOptions = mapAvailableScheduleSkills(SAMPLE_SKILLS, 'en');
    expect(enOptions[0]?.displayName).toBe('pr-followup');
  });

  it('filters by localized name, canonical name, or description and excludes already-picked skills', () => {
    const options = mapAvailableScheduleSkills(SAMPLE_SKILLS, 'zh');

    expect(filterScheduleSkills(options, '跟进', '').map((o) => o.canonicalName)).toEqual(['pr-followup']);
    expect(filterScheduleSkills(options, 'ci', '').map((o) => o.canonicalName)).toEqual(['ci-monitor']);
    expect(
      filterScheduleSkills(options, '', '/skill:pr-followup 检查评论').map((o) => o.canonicalName),
    ).toEqual(['ci-monitor']);
  });

  it('replaces an active slash range inline when picking a skill via /', () => {
    const result = insertSkillTokenInWire({
      wire: '帮我 /pr 检查评论',
      skillName: 'pr-followup',
      slashRange: { start: 3, end: 6 },
    });
    expect(result.nextWire).toBe('帮我 /skill:pr-followup  检查评论');
    expect(result.nextCaret).toBe(3 + '/skill:pr-followup '.length);
  });

  it('prepends the skill when picked via button and no leading skill exists yet', () => {
    const result = insertSkillTokenInWire({
      wire: '根据新评论修复代码并跑测试',
      skillName: 'pr-followup',
      caretOffset: 5,
    });
    expect(result.nextWire).toBe('/skill:pr-followup 根据新评论修复代码并跑测试');
    expect(result.nextCaret).toBe('/skill:pr-followup '.length);
  });

  it('inserts at caret with clean spacing when a leading skill already exists', () => {
    const result = insertSkillTokenInWire({
      wire: '/skill:pr-followup 检查状态',
      skillName: 'ci-monitor',
      caretOffset: '/skill:pr-followup 检查状态'.length,
    });
    expect(result.nextWire).toBe('/skill:pr-followup 检查状态 /skill:ci-monitor ');
    expect(result.nextCaret).toBe(result.nextWire.length);
  });

  it('maps and inserts external runtime skills with leading /<name> prefix instead of /skill:', () => {
    const options = mapExternalScheduleSkills(
      [
        { name: 'review-agent', description: 'Review diff', source: 'skill' },
        { name: '/goal', description: 'Run until done', source: 'command' },
      ],
      'Codex',
    );
    expect(options.map((o) => ({ name: o.canonicalName, prefix: o.wirePrefix }))).toEqual([
      { name: 'review-agent', prefix: '/' },
      { name: 'goal', prefix: '/' },
    ]);

    expect(
      filterScheduleSkills(options, '', '/review-agent 检查 PR').map((o) => o.canonicalName),
    ).toEqual(['goal']);

    const inline = insertSkillTokenInWire({
      wire: '每天检查 /rev 改动',
      skillName: 'review-agent',
      slashRange: { start: 5, end: 9 },
      wirePrefix: '/',
    });
    expect(inline.nextWire).toBe('/review-agent 每天检查 改动');

    const viaButton = insertSkillTokenInWire({
      wire: '检查 PR #418',
      skillName: 'review-agent',
      wirePrefix: '/',
    });
    expect(viaButton.nextWire).toBe('/review-agent 检查 PR #418');
    expect(viaButton.nextCaret).toBe('/review-agent '.length);
  });
});
