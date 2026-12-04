import { describe, it, expect } from 'vitest';
import type { CommandEntry } from '@/features/chat/palette/command-palette.types';
import { externalWireTokensFromCommands } from '@/features/chat/palette/external-wire-tokens';
import { refreshSlashCommandWireIndex } from '@/features/chat/palette/slash-command-wire';
import { parseMessageSegments, parseSkillWireSegments } from '@/features/chat/messages/user-message-segments.parse';

const cmdFixtures: CommandEntry[] = [
  {
    id: 'session.clear',
    name: 'clear',
    aliases: [],
    description: '',
    category: 'session',
    acceptsArgs: false,
    acceptsContext: false,
    examples: [],
  },
];

describe('parseMessageSegments', () => {
  it('treats path-shaped text as plain text because references are structured', () => {
    expect(parseMessageSegments('x @file:src/a.ts y')).toEqual([
      { kind: 'text', text: 'x @file:src/a.ts y' },
    ]);
  });

  it('treats removed wire prefixes as plain text', () => {
    expect(parseMessageSegments('a @doc:notes/x.md b')).toEqual([{ kind: 'text', text: 'a @doc:notes/x.md b' }]);
  });

  it('parses registered slash commands', () => {
    refreshSlashCommandWireIndex(cmdFixtures);
    expect(parseMessageSegments('/clear please')).toEqual([
      { kind: 'command', name: 'clear' },
      { kind: 'text', text: ' please' },
    ]);
  });

  it('parses leading external runtime skill and command tokens without matching mid-sentence', () => {
    refreshSlashCommandWireIndex(cmdFixtures);
    const tokens = externalWireTokensFromCommands([
      { name: 'wt-start-worktree', source: 'command' },
      { name: 'review-agent', source: 'skill' },
      { name: 'clear', source: 'skill' },
    ]);

    expect(parseMessageSegments('/wt-start-worktree 修复这个问题', tokens)).toEqual([
      { kind: 'command', name: 'wt-start-worktree' },
      { kind: 'text', text: ' 修复这个问题' },
    ]);

    expect(parseMessageSegments('/review-agent 检查改动', tokens)).toEqual([
      { kind: 'skill', name: 'review-agent', external: true },
      { kind: 'text', text: ' 检查改动' },
    ]);

    // External skill shadows a same-named host command at the leading position.
    expect(parseMessageSegments('/clear now', tokens)).toEqual([
      { kind: 'skill', name: 'clear', external: true },
      { kind: 'text', text: ' now' },
    ]);

    // Mid-sentence mentions remain plain text.
    expect(parseMessageSegments('check /wt-start-worktree docs', tokens)).toEqual([
      { kind: 'text', text: 'check /wt-start-worktree docs' },
    ]);
  });
});

describe('parseSkillWireSegments', () => {
  it('splits skill tokens and surrounding text', () => {
    expect(parseSkillWireSegments('hello /skill:foo bar')).toEqual([
      { kind: 'text', text: 'hello ' },
      { kind: 'skill', name: 'foo' },
      { kind: 'text', text: ' bar' },
    ]);
  });

  it('returns single text block when no skill token', () => {
    expect(parseSkillWireSegments('plain only')).toEqual([{ kind: 'text', text: 'plain only' }]);
  });

  it('handles leading skill', () => {
    expect(parseSkillWireSegments('/skill:babysit rest')).toEqual([
      { kind: 'skill', name: 'babysit' },
      { kind: 'text', text: ' rest' },
    ]);
  });

  it('does not merge CJK typed after the skill id into the skill name', () => {
    expect(parseSkillWireSegments('/skill:docx阿迪')).toEqual([
      { kind: 'skill', name: 'docx' },
      { kind: 'text', text: '阿迪' },
    ]);
  });
});
