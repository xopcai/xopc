export interface EventSelector {
  source: string;
  type: string;
}

export interface EventSourceDescription extends EventSelector {
  resource?: string;
  version?: number;
  push?: boolean;
  pull?: boolean;
  ordered?: boolean;
  fields?: string[];
  connectorId?: string;
  accounts?: { accountRef: string; label: string; managed?: boolean }[];
  example?: Record<string, string | string[]>;
  recovery?: string;
}

export interface SubscriptionSpec {
  discovery?: { autoResume: boolean; allowCreate: boolean };
  resource: string;
  purpose: string;
  requiresDelivery?: boolean;
  selectors: EventSelector[];
  mode: 'immediate' | 'collect' | 'digest' | 'latest';
  digestAt?: string;
  timezone?: string;
  notification: 'always' | 'on_change' | 'history_only';
}

export interface EventSubscription extends SubscriptionSpec {
  planDigest?: string;
  watches?: NonNullable<EventSubscription['watch']>[];
  derived?: boolean;
  migrationAccounts?: { toolkit: string; definition: string }[];
  canMigrate?: boolean;
  migration?: 'preview' | 'switched';
  replaced?: boolean;
  watch?: {
    transport?: string;
    verificationOnly?: boolean;
    gap?: boolean;
    startedAt?: number;
    selector?: EventSelector;
    removable?: boolean;
    selfMention?: string;
    requiresLink?: boolean;
    follow?: {
      repository: string;
      maxTargets: number;
      expires: number;
      label: string;
      changes: string[];
      limited: boolean;
      blocked: boolean;
    };
    definition: string;
    label: string;
    scope: Record<string, string | string[]>;
    actions: string[];
    status: string;
    lastSuccess?: number;
    lastEvent?: number;
  };
  draftExpiresAt?: number | null;
  parentId?: string;
  singleEvent?: string;
  id: string;
  revision: number;
  pendingAction?: 'pause' | 'resume' | 'cancel';
  unavailable?: boolean;
  state: 'draft' | 'active' | 'paused' | 'cancelled';
}

export interface EventSubscriptionView {
  replies?: GitHubReply[];
  choices?: Array<{
    id: string;
    parent: string;
    stamp: string;
    originTranscript: string;
    complete: boolean;
    candidates: Array<{ id: string; transcript: string; relation: string; revision?: string }>;
  }>;
  shadow: boolean;
  sources: EventSourceDescription[];
  subscriptions: EventSubscription[];
  recent: {
    id: string;
    subscriptionId: string;
    state: string;
    error: string | null;
    reason: string | null;
    text: string | null;
  }[];
}

export interface GitHubReplyApproval {
  key: string;
  account: string;
  repository: string;
  repositoryId: number;
  number: number;
  thread: string;
  root: string;
  question: string;
  version: string;
  head: string;
  body: string;
  expiresAt: number;
}
export interface GitHubReply {
  batch: string;
  body: string;
  state: 'draft' | 'prepared' | 'sending' | 'unknown' | 'sent';
  approval?: GitHubReplyApproval;
  digest?: string;
  receipt?: { id: string; url: string; via: 'response' | 'reconciliation'; at: number };
  manualNote?: string;
  canCheck?: boolean;
}
