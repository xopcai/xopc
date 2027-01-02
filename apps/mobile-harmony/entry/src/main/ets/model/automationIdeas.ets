export type XopcAutomationIdeaSource = 'personalized' | 'autonomy_promotion' | 'store' | 'builtin';

export type XopcAutomationIdeaActivationMode = 'quick_create' | 'chat_setup' | 'connect_capability';

export type XopcAutomationIdeaFeedbackAction = 'dismiss' | 'snooze' | 'accept';

export interface XopcAutomationIdeaDraft {
  name: string;
  description?: string;
  cron: string;
  tz?: string;
  cadenceLabel: string;
  instruction: string;
  projectId?: string;
}

export interface XopcAutomationIdeaCapability {
  id: string;
  label: string;
  connected: boolean;
  setupHref?: string;
}

export interface XopcAutomationIdea {
  id: string;
  intentKey: string;
  source: XopcAutomationIdeaSource;
  category: string;
  icon: string;
  title: string;
  summary: string;
  cadenceLabel: string;
  reason?: string;
  prompt: string;
  activationMode: XopcAutomationIdeaActivationMode;
  draft?: XopcAutomationIdeaDraft;
  requiredCapabilities: XopcAutomationIdeaCapability[];
  projectId?: string;
  projectName?: string;
  graduated: boolean;
  score: number;
}

export interface XopcAutomationIdeaCategory {
  id: string;
  label: string;
  count: number;
}

export interface XopcAutomationIdeasScope {
  kind: 'workspace' | 'project';
  projectId?: string;
  projectName?: string;
}

export interface XopcAutomationIdeasResponse {
  scope: XopcAutomationIdeasScope;
  catalogSource: 'store' | 'cache' | 'builtin';
  featured: XopcAutomationIdea[];
  catalog: XopcAutomationIdea[];
  categories: XopcAutomationIdeaCategory[];
  personalizedCount: number;
  generatedAt: number;
}
