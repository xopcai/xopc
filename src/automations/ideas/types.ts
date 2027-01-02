import type {
  AutomationIdeaActivationMode,
  AutomationIdeaCategory,
  AutomationIdeaIcon,
  AutomationIdeaSource,
} from '@xopcai/gateway-contract';

export type AutomationIdeaLocale = 'zh' | 'en';

export interface AutomationIdeaTemplateDraft {
  name: string;
  description?: string;
  cron: string;
  cadenceLabel: string;
  instruction: string;
}

export interface AutomationIdeaCatalogEntry {
  id: string;
  intentKey: string;
  source: 'store' | 'builtin';
  category: AutomationIdeaCategory;
  icon: AutomationIdeaIcon;
  scope: 'workspace' | 'project' | 'both';
  title: string;
  summary: string;
  cadenceLabel: string;
  prompt: string;
  activationMode: Exclude<AutomationIdeaActivationMode, 'connect_capability'>;
  draft?: AutomationIdeaTemplateDraft;
  requiredCapabilities: string[];
  audienceTags: string[];
  dedupKeywords: string[];
  priority: number;
}

export interface PersonalizedAutomationIdeaEntry {
  id: string;
  intentKey: string;
  source: Extract<AutomationIdeaSource, 'personalized' | 'autonomy_promotion'>;
  category: AutomationIdeaCategory;
  icon: AutomationIdeaIcon;
  scope: 'workspace' | 'project';
  projectId?: string;
  projectName?: string;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  cadenceLabelZh: string;
  cadenceLabelEn: string;
  reasonZh: string;
  reasonEn: string;
  promptZh: string;
  promptEn: string;
  activationMode: Exclude<AutomationIdeaActivationMode, 'connect_capability'>;
  draftZh?: AutomationIdeaTemplateDraft;
  draftEn?: AutomationIdeaTemplateDraft;
  requiredCapabilities?: string[];
  scoreBoost?: number;
  createdAt: number;
  expiresAt?: number;
}

export interface PersonalizedAutomationIdeasRecord {
  ownerId: string;
  generatedAt: number;
  mode: 'heuristic' | 'dreaming';
  items: PersonalizedAutomationIdeaEntry[];
}

export interface AutomationIdeaFeedbackEntry {
  ideaId: string;
  intentKey?: string;
  action: 'dismiss' | 'snooze' | 'accept';
  until: number;
  updatedAt: number;
}

export interface AutomationIdeasReadinessContext {
  hasWebSearch: boolean;
  hasConnectedTools: boolean;
  hasChannels: boolean;
  hasBrowser: boolean;
  hasNotes: boolean;
  hasProjects: boolean;
  connectedCapabilities: ReadonlySet<string>;
  recentProject?: { id: string; name: string };
  overdueTaskCount: number;
  recentNotesCount: number;
}

export interface ExistingAutomationSummary {
  id: string;
  name: string;
  description?: string;
  projectId?: string;
  enabled: boolean;
  instruction?: string;
  cron?: string;
}
