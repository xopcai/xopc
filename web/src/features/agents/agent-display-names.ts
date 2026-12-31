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
    defaultNames: ['main', 'Main', 'Assistant', 'Smart Assistant', 'General agent', '通用助手', '通用智能体'],
    defaultDescriptions: [
      'General assistant',
      'General-purpose AI assistant.',
      'General-purpose personal assistant.',
      'Your personal intelligent assistant for answering questions, handling everyday tasks, and chatting with you anytime.',
    ],
  },
  coder: {
    key: 'coding',
    defaultNames: ['coder', 'Coder', 'Coding Expert', 'Coding agent', '编程助手', '编程智能体', '编程专家'],
    defaultDescriptions: [
      'Software development, debugging, refactoring, and tests.',
      'Software engineering agent for repository understanding, implementation, debugging, refactoring, tests, and review.',
    ],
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

export function isBuiltInBaselineAgent(agent: { id: string; readOnly?: boolean }): boolean {
  return agent.readOnly === true || Boolean(presentationFor(agent.id));
}

export function isAssistantRecordId(agentId: string): boolean {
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
  if (isAssistantRecordId(ag.id) && (!d || isDefaultValue(d, [
    'An AI agent that adapts its responses to the user and coordinates work.',
    'A personal AI that adapts its responses to the user and coordinates work.',
  ]))) {
    return agentsMessages.listAssistantRecordDescription;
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
