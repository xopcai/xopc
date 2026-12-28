export const USER_CONTEXT_PRINCIPAL_ID = 'local-owner';

export const PERSONAL_DOMAINS = [
  'identity', 'life_history', 'health', 'emotion', 'personality', 'cognition',
  'values', 'motivation', 'goals', 'capabilities', 'behavior', 'preferences',
  'relationships', 'resources_constraints', 'environment', 'digital_life',
] as const;

export type PersonalDomain = typeof PERSONAL_DOMAINS[number];

export type KnowledgeVisibilityScope = 'global' | 'agent' | 'workspace' | 'project' | 'session';
export type KnowledgeContentSource = 'memory' | 'local_import' | 'connector';

export interface KnowledgeReadPolicy {
  scopes: readonly KnowledgeVisibilityScope[];
  contentSources: readonly KnowledgeContentSource[];
}

export type UserProfile = {
  callName: string;
  role: string;
  primaryGoal: string;
  pronouns: string;
  timezone: string;
  locale: string;
  accessibility: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
};

export type UserContextScope = {
  type: 'global' | 'workspace' | 'project' | 'session';
  id?: string;
};

export const UNDERSTANDING_KINDS = [
  'preference',
  'boundary',
  'relationship',
  'routine',
  'current_state',
  'long_term_goal',
  'project_context',
  'task_lesson',
  'derived_insight',
] as const;

export type UnderstandingKind = typeof UNDERSTANDING_KINDS[number];

export type UnderstandingStatus =
  | 'candidate'
  | 'active'
  | 'needs_review'
  | 'stale'
  | 'archived'
  | 'rejected';

export type UserUnderstanding = {
  id: string;
  kind: UnderstandingKind;
  canonicalKey: string;
  status: UnderstandingStatus;
  scope: UserContextScope;
  explicitness: 'explicit' | 'observed' | 'inferred';
  durability: 'ephemeral' | 'durable' | 'recurring';
  sensitivity: 'normal' | 'personal' | 'secret' | 'regulated';
  disclosurePolicy: 'silent' | 'referenceable' | 'ask_before_reference';
  confidence: number;
  statement: string;
  payload: Record<string, unknown>;
  versionId: string;
  validFrom?: number;
  validTo?: number;
  expiresAt?: number;
  reviewAt?: number;
  conflictGroupId?: string;
  supersedesId?: string;
  createdAt: number;
  updatedAt: number;
};

export type CollaborationRule = {
  id: string;
  category: 'communication' | 'execution' | 'boundary' | 'routine' | 'initiative';
  status: 'active' | 'disabled' | 'archived';
  priority: number;
  scope: UserContextScope;
  conditions: Record<string, unknown>;
  statement: string;
  revisionId: string;
  createdAt: number;
  updatedAt: number;
};

export type ContextEvidence = {
  id: string;
  sourceType: 'conversation' | 'connector' | 'user' | 'runtime';
  sourceInstanceId?: string;
  sourceRef: string;
  sourceRunId?: string;
  sourceItemId?: string;
  conversationId?: string;
  turnId?: string;
  messageId?: string;
  contentHash?: string;
  retentionPolicy?: 'metadata_only' | 'derived_only' | 'bounded_raw';
  processingPolicy?: 'local_only' | 'remote_allowed';
  extractorId?: string;
  extractorVersion?: string;
  redactedExcerpt?: string;
  trustLevel: 'owner' | 'trusted' | 'untrusted';
  observedAt: number;
  ingestedAt: number;
  createdAt: number;
};
