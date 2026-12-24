import { describe, expect, it } from 'vitest';

import type {
  AgentPaletteItem,
  CommandPaletteItem,
  SkillPaletteItem,
} from '@/features/chat/palette/command-palette.types';
import {
  buildPaletteSections,
  resolveExternalAgentPaletteCommands,
  resolveExternalAgentPaletteItems,
} from '@/features/chat/palette/use-command-palette';

function command(name: string): CommandPaletteItem {
  return {
    kind: 'command',
    id: `command:${name}`,
    name,
    description: `Command ${name}`,
    category: 'session',
    aliases: [],
    acceptsArgs: false,
    acceptsContext: false,
    examples: [],
  };
}

function skill(name: string, status: SkillPaletteItem['availability']['status'] = 'available'): SkillPaletteItem {
  return {
    kind: 'skill',
    id: `skill:${name}`,
    name,
    canonicalName: name,
    description: `Skill ${name}`,
    category: 'skill',
    availability: { status },
  };
}

const agent: AgentPaletteItem = {
  kind: 'agent',
  id: 'agent:writer',
  agentId: 'writer',
  name: 'Writing assistant',
  description: 'Writes content',
  category: 'agent',
};

describe('buildPaletteSections', () => {
  it('returns every matching item without a display cap', () => {
    const commands = Array.from({ length: 30 }, (_, index) => command(`command-${index}`));
    const result = buildPaletteSections(commands, {
      query: '',
      value: '/',
      commandsAllowed: true,
      agentsAllowed: true,
    });

    expect(result.flatItems).toHaveLength(30);
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0]?.items).toHaveLength(30);
  });

  it('keeps filtered results grouped in skill, command, agent order', () => {
    const result = buildPaletteSections([
      command('write-command'),
      agent,
      skill('write-skill'),
    ], {
      query: 'write',
      value: '/write',
      commandsAllowed: true,
      agentsAllowed: true,
    });

    expect(result.sections.map((section) => section.kind)).toEqual(['skill', 'command', 'agent']);
    expect(result.flatItems.map((item) => item.kind)).toEqual(['skill', 'command', 'agent']);
  });

  it('only exposes skills for an inline slash token', () => {
    const result = buildPaletteSections([skill('writer'), command('write'), agent], {
      query: 'w',
      value: 'Please /w',
      commandsAllowed: false,
      agentsAllowed: false,
    });

    expect(result.flatItems.map((item) => item.kind)).toEqual(['skill']);
  });

  it('hides unavailable skills by default and reveals them through search', () => {
    const unavailable = skill('restricted', 'agent-denied');
    const defaultResult = buildPaletteSections([unavailable], {
      query: '',
      value: '/',
      commandsAllowed: true,
      agentsAllowed: true,
    });
    const searchResult = buildPaletteSections([unavailable], {
      query: 'restricted',
      value: '/restricted',
      commandsAllowed: true,
      agentsAllowed: true,
    });

    expect(defaultResult.flatItems).toEqual([]);
    expect(searchResult.flatItems).toEqual([unavailable]);
  });

  it('ranks external agent native commands ahead of host fallback commands on tie', () => {
    const extReview: CommandPaletteItem = {
      kind: 'command',
      id: 'ext-cmd:claude:review',
      name: 'review',
      description: 'Claude native review',
      category: 'extension',
      aliases: [],
      acceptsArgs: true,
      acceptsContext: true,
      examples: [],
    };
    const hostNew = command('new');
    const hostAbort = command('abort');

    const result = buildPaletteSections([hostAbort, hostNew, extReview], {
      query: '',
      value: '/',
      commandsAllowed: true,
      agentsAllowed: true,
    });

    expect(result.flatItems.map((item) => item.id)).toEqual([
      'ext-cmd:claude:review',
      'command:new',
      'command:abort',
    ]);
  });
});

describe('resolveExternalAgentPaletteCommands', () => {
  const hostCommands: CommandPaletteItem[] = [
    { ...command('new'), id: 'cmd:session.new', aliases: ['reset', 'restart'] },
    { ...command('abort'), id: 'cmd:session.abort', aliases: ['stop', 'cancel'] },
    { ...command('compact'), id: 'cmd:session.compact', acceptsArgs: true },
    { ...command('review'), id: 'cmd:review', category: 'tool', acceptsArgs: true },
    { ...command('clear'), id: 'cmd:session.clear' },
    { ...command('help'), id: 'cmd:system.help', aliases: ['h'] },
    { ...command('think'), id: 'cmd:thinking.think' },
  ];

  it('prioritizes external native commands over colliding xopc commands and hides incompatible host commands', () => {
    const items = resolveExternalAgentPaletteCommands({
      agentId: 'claude-agent',
      runtimeLabel: 'Claude Code',
      runtimeCommands: [
        { name: 'review', description: 'Review current diff', source: 'command' },
        { name: 'compact', description: 'Compact Claude context', source: 'command' },
        { name: 'clear', description: 'Clear Claude context', source: 'command' },
        { name: 'help', description: 'Show Claude help', source: 'command' },
      ],
      supportsCompact: false,
      hostCommands,
    });

    expect(items.map((item) => ({ id: item.id, name: item.name }))).toEqual([
      { id: 'ext-cmd:claude-agent:review', name: 'review' },
      { id: 'ext-cmd:claude-agent:compact', name: 'compact' },
      { id: 'ext-cmd:claude-agent:clear', name: 'clear' },
      { id: 'ext-cmd:claude-agent:help', name: 'help' },
      { id: 'cmd:session.new', name: 'new' },
      { id: 'cmd:session.abort', name: 'abort' },
    ]);
  });

  it('keeps host /compact only when runtime supportsCompact and does not expose native compact', () => {
    const codexItems = resolveExternalAgentPaletteCommands({
      agentId: 'codex-agent',
      runtimeLabel: 'Codex',
      runtimeCommands: [{ name: 'pdf', description: 'PDF skill', source: 'skill' }],
      supportsCompact: true,
      hostCommands,
    });

    expect(codexItems.map((item) => item.id)).toEqual([
      'ext-cmd:codex-agent:pdf',
      'cmd:session.new',
      'cmd:session.abort',
      'cmd:session.compact',
    ]);
  });

  it('shadows conflicting host commands and aliases when natively declared by external runtime', () => {
    const items = resolveExternalAgentPaletteCommands({
      agentId: 'agy-agent',
      runtimeLabel: 'Antigravity',
      runtimeCommands: [
        { name: 'reset', description: 'Native reset', source: 'command' },
        { name: 'compact', description: 'Native compact', source: 'command' },
      ],
      supportsCompact: true,
      hostCommands,
    });

    const hostNew = items.find((item) => item.id === 'cmd:session.new');
    expect(hostNew?.aliases).toEqual(['restart']);
    expect(items.some((item) => item.id === 'cmd:session.compact')).toBe(false);
    expect(items.some((item) => item.id === 'ext-cmd:agy-agent:compact')).toBe(true);
  });

  it('shadows conflicting host /watch alias when an external runtime declares /schedule, and keeps it otherwise', () => {
    const withWatch: CommandPaletteItem[] = [
      ...hostCommands,
      { ...command('watch'), id: 'cmd:tool.watch', category: 'tool', aliases: ['schedule'], acceptsArgs: true },
    ];
    const withNativeSchedule = resolveExternalAgentPaletteItems({
      agentId: 'ext-with-schedule',
      runtimeLabel: 'External',
      runtimeCommands: [{ name: 'schedule', description: 'Native schedule', source: 'command' }],
      supportsCompact: false,
      hostCommands: withWatch,
    });
    const shadowedWatch = withNativeSchedule.find((item) => item.kind === 'command' && item.id === 'cmd:tool.watch');
    expect(shadowedWatch?.kind === 'command' && shadowedWatch.aliases).toEqual([]);
    expect(withNativeSchedule.some((item) => item.kind === 'command' && item.id === 'ext-cmd:ext-with-schedule:schedule')).toBe(true);

    const withoutNativeSchedule = resolveExternalAgentPaletteItems({
      agentId: 'ext-no-schedule',
      runtimeLabel: 'External',
      runtimeCommands: [],
      supportsCompact: false,
      hostCommands: withWatch,
    });
    const fallbackWatch = withoutNativeSchedule.find((item) => item.kind === 'command' && item.id === 'cmd:tool.watch');
    expect(fallbackWatch?.kind === 'command' && fallbackWatch.aliases).toEqual(['schedule']);
  });

  it('splits external source="skill" into skill palette items with leading /<name> insertText and supports inline slash', () => {
    const items = resolveExternalAgentPaletteItems({
      agentId: 'codex-agent',
      runtimeLabel: 'Codex',
      runtimeCommands: [
        { name: 'review-agent', description: 'Review current diff', source: 'skill' },
        { name: 'compact', description: 'Native compact skill', source: 'skill' },
        { name: 'plan', description: 'Plan mode', source: 'command' },
      ],
      supportsCompact: true,
      hostCommands,
    });

    expect(items.map((item) => ({ kind: item.kind, id: item.id }))).toEqual([
      { kind: 'skill', id: 'ext-skill:codex-agent:review-agent' },
      { kind: 'skill', id: 'ext-skill:codex-agent:compact' },
      { kind: 'command', id: 'ext-cmd:codex-agent:plan' },
      { kind: 'command', id: 'cmd:session.new' },
      { kind: 'command', id: 'cmd:session.abort' },
    ]);
    const skillItem = items[0] as SkillPaletteItem;
    expect(skillItem.insertText).toBe('/review-agent ');
    expect(skillItem.source).toBe('Codex');

    // Inline `/` mid-sentence still surfaces external skills while hiding commands.
    const inline = buildPaletteSections(items, {
      query: 'rev',
      value: '帮我 /rev',
      commandsAllowed: false,
      agentsAllowed: false,
      skillsAllowed: true,
    });
    expect(inline.sections.map((section) => section.kind)).toEqual(['skill']);
    expect(inline.flatItems.map((item) => item.id)).toEqual(['ext-skill:codex-agent:review-agent']);

    // Already-picked leading external skill is omitted from subsequent inline `/` queries.
    const alreadySelected = buildPaletteSections(items, {
      query: '',
      value: '/review-agent 帮我 /',
      commandsAllowed: false,
      agentsAllowed: false,
      skillsAllowed: true,
    });
    expect(alreadySelected.flatItems.map((item) => item.id)).toEqual(['ext-skill:codex-agent:compact']);
  });

  it('surfaces all external runtime skills/commands as skills and omits host commands when skillsOnly=true', () => {
    const items = resolveExternalAgentPaletteItems({
      agentId: 'agy-agent',
      runtimeLabel: 'Antigravity',
      runtimeCommands: [
        { name: 'dingtalk-doc', description: 'DingTalk docs', source: 'command' },
        { name: 'review-agent', description: 'Review diff', source: 'skill' },
      ],
      supportsCompact: true,
      hostCommands,
      skillsOnly: true,
    });

    expect(items.map((item) => ({ kind: item.kind, id: item.id, insertText: item.kind === 'skill' ? item.insertText : undefined }))).toEqual([
      { kind: 'skill', id: 'ext-skill:agy-agent:dingtalk-doc', insertText: '/dingtalk-doc ' },
      { kind: 'skill', id: 'ext-skill:agy-agent:review-agent', insertText: '/review-agent ' },
    ]);

    const inline = buildPaletteSections(items, {
      query: 'ding',
      value: '帮我 /ding',
      commandsAllowed: false,
      agentsAllowed: false,
      skillsAllowed: true,
    });
    expect(inline.sections.map((section) => section.kind)).toEqual(['skill']);
    expect(inline.flatItems.map((item) => item.id)).toEqual(['ext-skill:agy-agent:dingtalk-doc']);
  });
});
