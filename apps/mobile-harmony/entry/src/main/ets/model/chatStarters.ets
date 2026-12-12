export type XopcStarterSource =
  | 'project_context'
  | 'proactive_inbox'
  | 'follow_up_matter'
  | 'home_opportunity'
  | 'pulse_digest'
  | 'welcome_readiness';

export type XopcStarterIconKind =
  | 'integration'
  | 'code_change'
  | 'mail'
  | 'calendar'
  | 'risk'
  | 'research'
  | 'digest'
  | 'project'
  | 'setup';

export type XopcStarterCitationSourceType =
  | 'project'
  | 'task'
  | 'conversation'
  | 'calendar'
  | 'mail'
  | 'communication'
  | 'github'
  | 'local_git'
  | 'local_folder'
  | 'web_watch'
  | 'file'
  | 'user_model';

export interface XopcStarterCitation {
  anchorText: string;
  sourceType: XopcStarterCitationSourceType;
  sourceLabel: string;
  excerpt: string;
  observedAt?: number;
  href?: string;
}

export interface XopcStarterContextBinding {
  projectId?: string;
  projectName?: string;
  evidenceCount: number;
}

export type XopcStarterBackgroundActionKind = 'start_opportunity' | 'approve_proactive_item';

export interface XopcStarterBackgroundAction {
  kind: XopcStarterBackgroundActionKind;
  targetId: string;
  expectedRevision?: number;
  label: string;
}

export type XopcStarterFeedbackKind =
  | 'home_opportunity'
  | 'proactive_item'
  | 'follow_up_matter'
  | 'readiness_idea';

export interface XopcStarterFeedbackTarget {
  kind: XopcStarterFeedbackKind;
  targetId: string;
  expectedRevision?: number;
}

export interface XopcStarterCard {
  id: string;
  source: XopcStarterSource;
  iconKind: XopcStarterIconKind;
  title: string;
  teaser: string;
  summary: string;
  citations: XopcStarterCitation[];
  ctaLabel: string;
  prefillPrompt: string;
  contextBinding?: XopcStarterContextBinding;
  backgroundAction?: XopcStarterBackgroundAction;
  feedbackTarget?: XopcStarterFeedbackTarget;
  expiresAt?: number;
}

export interface XopcStarterGreeting {
  callName?: string;
  timezone?: string;
}

export type XopcStarterScopeKind = 'global' | 'project';

export interface XopcStarterScope {
  kind: XopcStarterScopeKind;
  projectId?: string;
  projectName?: string;
}

export interface XopcStarterClarificationOption {
  id: string;
  label: string;
}

export interface XopcStarterClarification {
  id: string;
  revision: number;
  question: string;
  options: XopcStarterClarificationOption[];
  evidenceIds?: string[];
}

export interface XopcChatStartersResponse {
  greeting: XopcStarterGreeting;
  scope: XopcStarterScope;
  cards: XopcStarterCard[];
  clarification?: XopcStarterClarification;
  isColdStart: boolean;
  generatedAt: number;
}

export type XopcStarterDeckState = 'collapsed' | 'expanded' | 'focused';

export type XopcStarterFeedbackAction = 'already_done' | 'snoozed' | 'less_like_this' | 'discussed';

export interface XopcStarterSummarySegment {
  key: string;
  text: string;
  citation?: XopcStarterCitation;
}

export interface XopcStarterSummarySplit {
  segments: XopcStarterSummarySegment[];
  unmatchedCitations: XopcStarterCitation[];
}

export interface XopcStarterGreetingCopy {
  headline: string;
  subtitle: string;
}
