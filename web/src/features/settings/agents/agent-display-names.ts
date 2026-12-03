import type { StoreAgentLocalizations } from '@/features/settings/types/agent-gateway';
import type { AgentsSettingsMessages } from '@/i18n/messages';

type BuiltInAgentMessages = AgentsSettingsMessages['builtInAgents'];
type BuiltInAgentKey = keyof BuiltInAgentMessages;

type BuiltInAgentPresentation = {
  key: BuiltInAgentKey;
  defaultNames: readonly string[];
  defaultDescriptions: readonly string[];
};

/**
 * Stable agent IDs select translation entries. Persisted profile strings are
 * only substituted when they still match a shipped default, so user edits
 * remain literal across locale changes.
 */
const BUILT_IN_AGENT_PRESENTATIONS: Readonly<Record<string, BuiltInAgentPresentation>> = {
  main: {
    key: 'assistant',
    defaultNames: ['main', 'Main', 'Smart Assistant'],
    defaultDescriptions: [
      'General assistant',
      'General-purpose personal assistant.',
      'Your personal intelligent assistant for answering questions, handling everyday tasks, and chatting with you anytime.',
    ],
  },
  conductor: {
    key: 'conductor',
    defaultNames: ['conductor', 'Conductor'],
    defaultDescriptions: [
      'Talks with the user, delegates complex work to specialist Agents, and delivers verified results.',
      'User-facing coordination Agent for task planning, delegation, progress, verification, and reporting to the user.',
    ],
  },
  'task-router': {
    key: 'taskRouter',
    defaultNames: ['task-router', 'Task Router'],
    defaultDescriptions: ['Selects one suitable specialist for a delegated task.'],
  },
  coder: {
    key: 'coding',
    defaultNames: ['coder', 'Coder', 'Coding Expert'],
    defaultDescriptions: [
      'Software development, debugging, refactoring, and tests.',
      'Software engineering agent for repository understanding, implementation, debugging, refactoring, tests, and review.',
    ],
  },
  writer: {
    key: 'writing',
    defaultNames: ['writer', 'Writer', 'Writing Assistant'],
    defaultDescriptions: ['Drafting, editing, rewriting, and audience-aware content.'],
  },
  researcher: {
    key: 'research',
    defaultNames: ['researcher', 'Researcher', 'Research Assistant'],
    defaultDescriptions: ['Deep research, source comparison, and fact synthesis.'],
  },
  'data-analyst': {
    key: 'data',
    defaultNames: ['data-analyst', 'Data Analyst'],
    defaultDescriptions: ['Data cleaning, analysis, visualization, and reproducible reports.'],
  },
  creative: {
    key: 'creative',
    defaultNames: ['creative', 'Creative', 'Creative Assistant'],
    defaultDescriptions: ['Visual direction, image prompts, design critique, and creative options.'],
  },
};

function normalized(value: string | undefined): string {
  return value?.trim().toLowerCase() ?? '';
}

function isDefaultValue(value: string | undefined, defaults: readonly string[]): boolean {
  const normalizedValue = normalized(value);
  return Boolean(normalizedValue) && defaults.some((candidate) => normalized(candidate) === normalizedValue);
}

function presentationFor(agentId: string): BuiltInAgentPresentation | undefined {
  return BUILT_IN_AGENT_PRESENTATIONS[normalized(agentId)];
}

export function isPersonalAgentId(agentId: string): boolean {
  return /^personal-[a-f0-9]{12}$/.test(normalized(agentId));
}

function targetStoreLocale(agentsMessages: AgentsSettingsMessages): 'zh-CN' | 'en' {
  return /[\u4e00-\u9fff]/.test(agentsMessages.builtInAgents.assistant.name) ? 'zh-CN' : 'en';
}

function localizedStoreEntry(
  localizations: StoreAgentLocalizations | undefined,
  agentsMessages: AgentsSettingsMessages,
): { displayName?: string; description?: string } | undefined {
  if (!localizations) return undefined;
  const target = targetStoreLocale(agentsMessages);
  return localizations[target] ?? (target === 'zh-CN' ? localizations.zh : undefined);
}

export function agentListDisplayName(
  ag: { id: string; name?: string | undefined; storeLocalizations?: StoreAgentLocalizations | undefined },
  agentsMessages: AgentsSettingsMessages,
): string {
  const n = ag.name?.trim();
  const presentation = presentationFor(ag.id);
  if (presentation && (!n || isDefaultValue(n, presentation.defaultNames))) {
    return agentsMessages.builtInAgents[presentation.key].name;
  }
  const localizedStore = localizedStoreEntry(ag.storeLocalizations, agentsMessages);
  if (localizedStore?.displayName && ag.storeLocalizations) {
    const shippedNames = [
      ag.id,
      ...Object.values(ag.storeLocalizations)
        .map((entry) => entry?.displayName)
        .filter((value): value is string => Boolean(value?.trim())),
    ];
    if (!n || isDefaultValue(n, shippedNames)) {
      return localizedStore.displayName;
    }
  }
  return n || ag.id;
}

export function agentListDisplayDescription(
  ag: { id: string; description?: string | undefined; storeLocalizations?: StoreAgentLocalizations | undefined },
  agentsMessages: AgentsSettingsMessages,
): string {
  const d = ag.description?.trim();
  if (isPersonalAgentId(ag.id) && (!d || isDefaultValue(d, [
    'A personal AI that adapts its responses to the user and coordinates work.',
  ]))) {
    return agentsMessages.listPersonalAgentDescription;
  }
  const presentation = presentationFor(ag.id);
  if (presentation && (!d || isDefaultValue(d, presentation.defaultDescriptions))) {
    return agentsMessages.builtInAgents[presentation.key].description;
  }
  const localizedStore = localizedStoreEntry(ag.storeLocalizations, agentsMessages);
  if (localizedStore?.description && ag.storeLocalizations) {
    const shippedDescriptions = Object.values(ag.storeLocalizations)
      .map((entry) => entry?.description)
      .filter((value): value is string => Boolean(value?.trim()));
    if (!d || isDefaultValue(d, shippedDescriptions)) {
      return localizedStore.description;
    }
  }
  return d || '';
}
