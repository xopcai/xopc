import type { SelectItem } from '@earendil-works/pi-tui';

import { SearchableSelectList } from './searchable-select-list.js';
import { searchableSelectListTheme } from '../theme.js';
import type { SlashCommandDef } from '../tui-commands.js';

export interface CommandPaletteAction {
  id: string;
  label: string;
  description: string;
  shortcut?: string;
  run: () => void;
}

const PRIORITY_COMMAND_ORDER = [
  'model',
  'plan',
  'permissions',
  'diff',
  'review',
  'resume',
  'new',
  'rewind',
  'fork',
  'tree',
  'timeline',
  'project',
  'side',
  'compact',
  'ps',
  'subagents',
  'skills',
  'mcp',
  'plugins',
  'worktree',
  'settings',
  'copy',
  'help',
];

/**
 * Builds fuzzy-searchable items for the Global Command Palette, prioritizing
 * core daily actions followed by all available slash commands.
 */
export function buildCommandPaletteItems(
  commands: readonly SlashCommandDef[],
  extraActions: readonly CommandPaletteAction[] = [],
): SelectItem[] {
  const priorityIndex = new Map(PRIORITY_COMMAND_ORDER.map((name, idx) => [name, idx]));
  const items: SelectItem[] = [];
  const seen = new Set<string>();

  for (const action of extraActions) {
    if (seen.has(action.id)) continue;
    seen.add(action.id);
    items.push({
      value: `action:${action.id}`,
      label: action.shortcut ? `${action.label} (${action.shortcut})` : action.label,
      description: action.description,
    });
  }

  const sortedCommands = [...commands]
    .filter((cmd) => cmd.name !== 'palette' && !seen.has(`cmd:${cmd.name}`))
    .sort((a, b) => {
      const pa = priorityIndex.get(a.name) ?? Number.MAX_SAFE_INTEGER;
      const pb = priorityIndex.get(b.name) ?? Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });

  for (const cmd of sortedCommands) {
    seen.add(`cmd:${cmd.name}`);
    items.push({
      value: `cmd:${cmd.name}`,
      label: `/${cmd.name}`,
      description: cmd.description,
    });
  }

  return items;
}

/**
 * Creates a keyboard-first Global Command Palette overlay powered by SearchableSelectList.
 */
export function createCommandPalette(options: {
  commands: readonly SlashCommandDef[];
  extraActions?: readonly CommandPaletteAction[];
  onExecuteSlashCommand: (commandName: string) => void;
  onCancel: () => void;
}): SearchableSelectList {
  const actionMap = new Map((options.extraActions ?? []).map((a) => [a.id, a]));
  const items = buildCommandPaletteItems(options.commands, options.extraActions);
  const list = new SearchableSelectList(
    items,
    12,
    searchableSelectListTheme,
    {
      searchPromptText: 'Command palette > ',
      wrapNavigation: true,
    },
  );
  list.onSelect = (item) => {
    if (item.value.startsWith('action:')) {
      const action = actionMap.get(item.value.slice('action:'.length));
      action?.run();
      return;
    }
    if (item.value.startsWith('cmd:')) {
      options.onExecuteSlashCommand(item.value.slice('cmd:'.length));
    }
  };
  list.onCancel = options.onCancel;
  return list;
}
