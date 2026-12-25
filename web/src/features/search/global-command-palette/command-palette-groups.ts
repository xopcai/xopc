import { messages } from '@/i18n/messages';
import type { StoredLanguage } from '@/lib/storage';

function commandPaletteGroups(language: StoredLanguage) {
  return messages(language).commandPalette.groups;
}

export function taskGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '任务' : 'Tasks';
}

export function noteGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '笔记' : 'Notes';
}

export function calendarGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '日程' : 'Calendar';
}

export function automationGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '自动化' : 'Automations';
}

export function localAppGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '本地应用' : 'Apps';
}

export function agentGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '智能体' : 'Agents';
}

export function recentGroupLabel(language: StoredLanguage): string {
  return language === 'zh' ? '最近打开' : 'Recent';
}

function commandPaletteGroupOrder(language: StoredLanguage): Record<string, number> {
  const g = commandPaletteGroups(language);
  return {
    [recentGroupLabel(language)]: -1,
    [g.navigate]: 0,
    [g.projects]: 1,
    [taskGroupLabel(language)]: 1.5,
    [calendarGroupLabel(language)]: 1.75,
    [g.connectors]: 2,
    [localAppGroupLabel(language)]: 2.25,
    [agentGroupLabel(language)]: 2.5,
    [automationGroupLabel(language)]: 2.75,
    [g.quickSettings]: 3,
    [g.extensions]: 4,
    [g.sessions]: 5,
    [noteGroupLabel(language)]: 5.5,
    [g.files]: 6,
    [g.commands]: 7,
    [g.skills]: 8,
    [g.actions]: 9,
  };
}

export function commandPaletteGroupCaps(language: StoredLanguage): Record<string, number> {
  const g = commandPaletteGroups(language);
  return {
    [recentGroupLabel(language)]: 5,
    [g.navigate]: 12,
    [g.projects]: 8,
    [taskGroupLabel(language)]: 8,
    [calendarGroupLabel(language)]: 6,
    [g.connectors]: 6,
    [localAppGroupLabel(language)]: 6,
    [agentGroupLabel(language)]: 6,
    [automationGroupLabel(language)]: 6,
    [g.quickSettings]: 12,
    [g.actions]: 8,
    [g.extensions]: 8,
    [g.sessions]: 8,
    [noteGroupLabel(language)]: 8,
    [g.files]: 10,
    [g.commands]: 6,
    [g.skills]: 6,
  };
}

export function commandPaletteGroupSortKey(
  language: StoredLanguage,
  groupLabel: string,
): number {
  return commandPaletteGroupOrder(language)[groupLabel] ?? 10;
}
