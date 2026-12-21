import { describe, expect, it, vi } from 'vitest';
import { stripVTControlCharacters } from 'node:util';

import { formatOsc52Sequence, isRemoteTerminalSession } from '../clipboard-text.js';
import { buildCommandPaletteItems, createCommandPalette } from '../components/command-palette.js';
import { TextViewer } from '../components/text-viewer.js';
import { highlightTerminalCode, type SyntaxHighlightPalette } from '../platform/syntax-highlight.js';
import { describeTuiBackendCapabilities, type TuiBackend } from '../tui-backend.js';
import {
  createTuiFileAutocompleteProvider,
  createTuiSkillAutocompleteProvider,
  splitFileQueryAnchor,
} from '../tui-file-autocomplete.js';
import { formatSubagentTranscript } from '../tui-subagent-format.js';
import { KeybindingsManager } from '@earendil-works/pi-tui';
import { XOPC_TUI_KEYBINDINGS } from '../xopc-tui-keybindings.js';

const PALETTE: SyntaxHighlightPalette = {
  code: '#E5E7EB',
  keyword: '#60A5FA',
  string: '#34D399',
  comment: '#6B7280',
  number: '#E5C07B',
  accent: '#60A5FA',
  success: '#34D399',
  error: '#F87171',
  dim: '#6B7280',
};

describe('TUI Phase 2 & 3 SOTA upgrades', () => {
  it('highlights TypeScript, Python, JSON, and unified diffs without losing text', () => {
    const tsCode = 'export const count = 42; // answer\nreturn "ok";';
    const tsLines = highlightTerminalCode(tsCode, 'ts', PALETTE);
    expect(tsLines).toHaveLength(2);
    expect(stripVTControlCharacters(tsLines.join('\n'))).toBe(tsCode);

    const diffCode = 'diff --git a/a.ts b/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new';
    const diffLines = highlightTerminalCode(diffCode, 'diff', PALETTE);
    expect(diffLines).toHaveLength(4);
    expect(stripVTControlCharacters(diffLines.join('\n'))).toBe(diffCode);

    const pyCode = '# comment\ndef greet():\n    return "hi"';
    const pyLines = highlightTerminalCode(pyCode, 'python', PALETTE);
    expect(stripVTControlCharacters(pyLines.join('\n'))).toBe(pyCode);
  });

  it('TextViewer preserves diff readability while sanitizing untrusted VT control sequences', () => {
    const keybindings = new KeybindingsManager(XOPC_TUI_KEYBINDINGS);
    const rawDiff = 'diff --git a/foo.ts b/foo.ts\n@@ -1,2 +1,2 @@\n-\x1b]52;c;evil\x07old\n+new';
    const viewer = new TextViewer('Working tree diff', rawDiff, {
      rows: () => 20,
      close: vi.fn(),
      render: vi.fn(),
      keybindings,
    });
    const rendered = viewer.render(80);
    const plain = rendered.map((line) => stripVTControlCharacters(line)).join('\n');
    expect(plain).toContain('diff --git a/foo.ts b/foo.ts');
    expect(plain).toContain('-old');
    expect(plain).toContain('+new');
    expect(plain).not.toContain('evil');
    viewer.dispose();
  });

  it('formats OSC 52 sequences for plain, tmux, and screen terminals and detects SSH', () => {
    const base = formatOsc52Sequence('hello', {});
    expect(base).toBe(`\x1b]52;c;${Buffer.from('hello').toString('base64')}\x07`);

    const tmux = formatOsc52Sequence('hello', { TMUX: '/tmp/tmux-1000/default,123,0' });
    expect(tmux.startsWith('\x1bPtmux;\x1b\x1b]52;c;')).toBe(true);
    expect(tmux.endsWith('\x1b\\')).toBe(true);

    expect(isRemoteTerminalSession({ SSH_TTY: '/dev/pts/1' })).toBe(true);
    expect(isRemoteTerminalSession({})).toBe(false);
  });

  it('preserves #L line anchors on @file autocomplete and supports @skill autocomplete', async () => {
    expect(splitFileQueryAnchor('src/app.ts#L10-L25')).toEqual({ pathQuery: 'src/app.ts', anchor: '#L10-L25' });
    expect(splitFileQueryAnchor('src/app.ts:12-30')).toEqual({ pathQuery: 'src/app.ts', anchor: '#L12-L30' });

    const fileProvider = createTuiFileAutocompleteProvider(async (_cid, q) =>
      q === 'src/app' ? [{ name: 'app.ts', path: 'src/app.ts', isDirectory: false }] : [],
    );
    const fileItems = await fileProvider('file:src/app#L10-L20', { conversationId: 'c1' });
    expect(fileItems).toHaveLength(1);
    expect(fileItems[0]?.value).toBe('@file:src/app.ts#L10-L20');

    const skillProvider = createTuiSkillAutocompleteProvider(() => ['deploy-check', 'code-review', 'db-audit']);
    const skillItems = await skillProvider('skill:rev', { conversationId: 'c1' });
    expect(skillItems).toHaveLength(1);
    expect(skillItems[0]?.value).toBe('@skill:code-review');
  });

  it('formats raw JSON subagent transcripts into readable turns', () => {
    const raw = JSON.stringify([
      { role: 'user', content: 'Inspect package.json' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Let me read the file.' },
          { type: 'toolCall', name: 'read_file', arguments: { path: 'package.json' } },
          { type: 'text', text: 'Found version 0.0.595.' },
        ],
      },
    ]);
    const formatted = formatSubagentTranscript(raw);
    expect(formatted).toContain('1. USER');
    expect(formatted).toContain('2. ASSISTANT');
    expect(formatted).toContain('[tool_call] read_file');
    expect(formatted).toContain('Found version 0.0.595.');
    expect(formatSubagentTranscript('plain text output')).toBe('plain text output');
  });

  it('describes TuiBackend capabilities explicitly', () => {
    const mockBackend = {
      resumeChat: vi.fn(),
      searchWorkspaceFiles: vi.fn(),
      refreshModels: vi.fn(),
    } as unknown as TuiBackend;
    const caps = describeTuiBackendCapabilities(mockBackend);
    expect(caps.canResumeRun).toBe(true);
    expect(caps.canSearchWorkspaceFiles).toBe(true);
    expect(caps.canRefreshModels).toBe(true);
    expect(caps.canResolveStartupProject).toBe(false);
    expect(caps.canSetDefaultAgent).toBe(false);
  });

  it('builds and executes items in the Global Command Palette', () => {
    const executed: string[] = [];
    const customRun = vi.fn();
    const commands = [
      { name: 'palette', description: 'Open palette' },
      { name: 'usage', description: 'Usage stats' },
      { name: 'model', description: 'Switch model' },
      { name: 'diff', description: 'Inspect diff' },
    ];
    const items = buildCommandPaletteItems(commands, [
      { id: 'toggle-plan', label: 'Toggle Plan Mode', description: 'Read-only planning', shortcut: 'Shift+Tab', run: customRun },
    ]);
    expect(items[0]?.value).toBe('action:toggle-plan');
    expect(items[1]?.value).toBe('cmd:model');
    expect(items[2]?.value).toBe('cmd:diff');
    expect(items.some((i) => i.value === 'cmd:palette')).toBe(false);

    const palette = createCommandPalette({
      commands,
      extraActions: [
        { id: 'toggle-plan', label: 'Toggle Plan Mode', description: 'Read-only planning', shortcut: 'Shift+Tab', run: customRun },
      ],
      onExecuteSlashCommand: (name) => executed.push(name),
      onCancel: vi.fn(),
    });
    palette.onSelect?.(items[1]!);
    expect(executed).toEqual(['model']);
    palette.onSelect?.(items[0]!);
    expect(customRun).toHaveBeenCalledTimes(1);
  });
});
