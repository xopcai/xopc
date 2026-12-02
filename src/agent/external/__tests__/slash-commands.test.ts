import { describe, expect, it } from 'vitest';

import {
  isExternalLeadingSlashCommand,
  parseExternalLeadingSlashCommand,
  resolveExternalSlashCommandDispositionFromCommands,
} from '../slash-commands.js';

describe('external slash commands policy', () => {
  it('parses leading slash commands and ignores filesystem paths', () => {
    expect(parseExternalLeadingSlashCommand('/review src/app.ts')).toEqual({
      name: 'review',
      args: 'src/app.ts',
    });
    expect(parseExternalLeadingSlashCommand('  /Compact@xopc_bot focus on auth  ')).toEqual({
      name: 'compact',
      args: 'focus on auth',
    });
    expect(parseExternalLeadingSlashCommand('/my-plugin:check --strict')).toEqual({
      name: 'my-plugin:check',
      args: '--strict',
    });
    expect(parseExternalLeadingSlashCommand('/Users/alice/project/file.ts')).toBeNull();
    expect(parseExternalLeadingSlashCommand('hello /review')).toBeNull();
    expect(isExternalLeadingSlashCommand('/clear')).toBe(true);
    expect(isExternalLeadingSlashCommand('/tmp/out.log')).toBe(false);
  });

  it('gives external runtime native commands priority over all xopc host commands', () => {
    const nativeCommands = [
      { name: 'review', description: 'Native review', source: 'command' as const },
      { name: 'compact', description: 'Native compact', source: 'command' as const },
      { name: '/new', description: 'Native new', source: 'command' as const },
      { name: 'reset', description: 'Native reset', source: 'command' as const },
      { name: 'stop', description: 'Native stop', source: 'command' as const },
    ];

    expect(
      resolveExternalSlashCommandDispositionFromCommands('/review diff', {
        nativeCommands,
        supportsCompact: true,
      }),
    ).toEqual({ owner: 'external', commandName: 'review', args: 'diff', nativeDeclared: true });

    expect(
      resolveExternalSlashCommandDispositionFromCommands('/compact', {
        nativeCommands,
        supportsCompact: true,
      }),
    ).toEqual({ owner: 'external', commandName: 'compact', args: '', nativeDeclared: true });

    expect(
      resolveExternalSlashCommandDispositionFromCommands('/new', {
        nativeCommands,
        supportsCompact: true,
      }),
    ).toEqual({ owner: 'external', commandName: 'new', args: '', nativeDeclared: true });

    expect(
      resolveExternalSlashCommandDispositionFromCommands('/reset', {
        nativeCommands,
        supportsCompact: true,
      }),
    ).toEqual({ owner: 'external', commandName: 'reset', args: '', nativeDeclared: true });

    expect(
      resolveExternalSlashCommandDispositionFromCommands('/stop', {
        nativeCommands,
        supportsCompact: true,
      }),
    ).toEqual({ owner: 'external', commandName: 'stop', args: '', nativeDeclared: true });
  });

  it('falls back to compatible xopc host commands only when not natively declared', () => {
    const claudeLike = {
      nativeCommands: [{ name: 'review', source: 'command' as const }],
      supportsCompact: false,
    };
    const codexLike = {
      nativeCommands: [{ name: 'pdf', source: 'skill' as const }],
      supportsCompact: true,
    };

    expect(resolveExternalSlashCommandDispositionFromCommands('/new', claudeLike)).toEqual({
      owner: 'host',
      action: 'reset',
      commandName: 'new',
      args: '',
    });
    expect(resolveExternalSlashCommandDispositionFromCommands('/abort', claudeLike)).toEqual({
      owner: 'host',
      action: 'abort',
      commandName: 'abort',
      args: '',
    });
    // Claude handles /compact itself (supportsCompact is false).
    expect(resolveExternalSlashCommandDispositionFromCommands('/compact', claudeLike)).toEqual({
      owner: 'external',
      commandName: 'compact',
      args: '',
      nativeDeclared: false,
    });
    // Codex implements driver.compactSession and does not expose native /compact.
    expect(resolveExternalSlashCommandDispositionFromCommands('/compact', codexLike)).toEqual({
      owner: 'host',
      action: 'compact',
      commandName: 'compact',
      args: '',
    });
  });

  it('passes incompatible xopc commands and unknown project commands straight to the external agent', () => {
    const opts = { nativeCommands: [], supportsCompact: true };
    for (const cmd of ['/clear', '/help', '/status', '/think high', '/btw question', '/custom-project-cmd']) {
      const disposition = resolveExternalSlashCommandDispositionFromCommands(cmd, opts);
      expect(disposition.owner).toBe('external');
    }
    expect(resolveExternalSlashCommandDispositionFromCommands('plain text', opts)).toEqual({
      owner: 'none',
    });
  });
});
