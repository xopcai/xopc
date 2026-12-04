// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { invalidateAgentRuntimeModelsCache } from '@/features/chat/api/registry-api';
import { refreshSlashCommandWireIndex } from '@/features/chat/palette/slash-command-wire';
import type { CommandEntry } from '@/features/chat/palette/command-palette.types';
import {
  isBareResetCommand,
  isTaskDestructiveCommand,
  parseLeadingSlashCommand,
} from '@/features/chat/session/slash-command-semantics';
import { isHostSlashCommandBlockingPageContext } from '@/features/chat/use-chat-composer-send';

describe('slash command semantics', () => {
  it.each(['/new', '/RESET', '/restart', '  /New  '])('recognizes bare reset command %s', (value) => {
    expect(isBareResetCommand(value)).toBe(true);
  });

  it('does not consume reset commands that carry a follow-up prompt', () => {
    expect(isBareResetCommand('/new continue with auth')).toBe(false);
  });

  it.each(['/new prompt', '/reset', '/RESTART', '/clear', '/archive'])('blocks destructive task command %s', (value) => {
    expect(isTaskDestructiveCommand(value)).toBe(true);
  });

  it('parses bot-addressed commands case-insensitively', () => {
    expect(parseLeadingSlashCommand('/RESET@xopc_bot')).toEqual({ name: 'reset', args: '' });
  });
});

describe('isHostSlashCommandBlockingPageContext', () => {
  beforeEach(async () => {
    localStorage.clear();
    await invalidateAgentRuntimeModelsCache();
    refreshSlashCommandWireIndex([
      { id: 'session.new', name: 'new', aliases: ['reset'], description: '', category: 'session', acceptsArgs: false, acceptsContext: false, examples: [] },
      { id: 'session.clear', name: 'clear', aliases: [], description: '', category: 'session', acceptsArgs: false, acceptsContext: false, examples: [] },
      { id: 'tool.review', name: 'review', aliases: [], description: '', category: 'tool', acceptsArgs: true, acceptsContext: false, examples: [] },
      { id: 'tool.watch', name: 'watch', aliases: ['schedule'], description: '', category: 'tool', acceptsArgs: true, acceptsContext: false, examples: [] },
      { id: 'session.compact', name: 'compact', aliases: [], description: '', category: 'session', acceptsArgs: true, acceptsContext: false, examples: [] },
    ] satisfies CommandEntry[]);
  });

  it('blocks registered xopc slash commands for built-in agents', () => {
    expect(isHostSlashCommandBlockingPageContext('/review diff')).toBe(true);
    expect(isHostSlashCommandBlockingPageContext('/clear')).toBe(true);
    expect(isHostSlashCommandBlockingPageContext('/unknown')).toBe(false);
  });

  it('allows colliding native external commands while still blocking active host fallbacks', () => {
    localStorage.setItem(
      'xopc.webchat.externalRuntimeModels.v1:antigravity',
      JSON.stringify({
        savedAt: Date.now(),
        payload: {
          runtimeKind: 'agy',
          runtimeLabel: 'Antigravity',
          status: 'ready',
          defaultModel: 'gemini-4-neon',
          models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', provider: 'Antigravity' }],
          commands: [
            { name: 'schedule', description: 'Native schedule', source: 'command' },
            { name: 'compact', description: 'Native compact', source: 'command' },
          ],
        },
      }),
    );

    const agyOpts = {
      isExternalAgent: true,
      externalAgentId: 'antigravity',
      externalSupportsCompact: false,
    };
    // External native & non-host colliding commands are allowed with pageContextDraft
    expect(isHostSlashCommandBlockingPageContext('/review diff', agyOpts)).toBe(false);
    expect(isHostSlashCommandBlockingPageContext('/clear', agyOpts)).toBe(false);
    expect(isHostSlashCommandBlockingPageContext('/schedule every 1h check', agyOpts)).toBe(false);
    expect(isHostSlashCommandBlockingPageContext('/compact', agyOpts)).toBe(false);

    // Active host fallbacks still block pageContextDraft
    expect(isHostSlashCommandBlockingPageContext('/new', agyOpts)).toBe(true);
    expect(isHostSlashCommandBlockingPageContext('/abort', agyOpts)).toBe(true);
    expect(isHostSlashCommandBlockingPageContext('/watch status', agyOpts)).toBe(true);

    // Codex supports host /compact and host /schedule fallback when not natively declared
    const codexOpts = {
      isExternalAgent: true,
      externalAgentId: 'codex',
      externalSupportsCompact: true,
    };
    expect(isHostSlashCommandBlockingPageContext('/compact', codexOpts)).toBe(true);
    expect(isHostSlashCommandBlockingPageContext('/schedule status', codexOpts)).toBe(true);
    expect(isHostSlashCommandBlockingPageContext('/watch status', codexOpts)).toBe(true);
  });
});
