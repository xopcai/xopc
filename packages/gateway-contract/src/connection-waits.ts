export type ConnectorConnectionTarget = {
  type: 'connector';
  connectorId: string;
};

export type StoreConnectorConnectionTarget = {
  type: 'store-connector';
  packageName: string;
  connectorId: string;
  version: string;
  sha256: string;
  reviewHash: string;
  description: string;
};

export type ConnectionTarget = ConnectorConnectionTarget | StoreConnectorConnectionTarget;

export type ConnectionNeed = {
  key: string;
  target: ConnectionTarget;
  label: string;
  capabilities: string[];
  accountId?: string;
  accountSelector?: string;
  sourceChoices?: Array<{ candidateRef: string; label: string }>;
  connectionId?: string;
  unavailable?: boolean;
  capabilityError?: string;
  managed?: {
    platformId: string;
    backendId: string;
    grant?: string;
    stage: 'device' | 'slack' | 'confirm' | 'choose' | 'ready';
    accounts?: Array<{ id: string; label: string; teamId: string; userId: string; epoch?: number }>;
    epoch?: number;
    revision?: string;
    failure?: 'denied' | 'expired' | 'failed' | 'changed';
  };
  attempt?: { id: string; connectionId?: string; expiresAt: number };
};

export type ConnectionCheckpoint = {
  entryId?: string;
  completedSteps: string[];
  pendingSteps: string[];
  timeRange?: { from: string; to: string; timezone: string; expression: string };
};

export type ConnectionWait = {
  id: string;
  principalId: string;
  conversationId: string;
  transcriptId: string;
  agentId: string;
  objectiveId: string;
  objectiveRevision: number;
  objectiveUpdatedAt: number;
  originInputId: string;
  originRunId: string;
  taskRunId?: string;
  summary: string;
  checkpoint: ConnectionCheckpoint;
  needs: ConnectionNeed[];
  status: 'open' | 'queued' | 'closed';
  resolution?: 'continued' | 'skipped' | 'cancelled' | 'replaced';
  intent?: { objectiveRevision: number; validUntil: number };
  scopeConfirmedAt?: number;
  lastAction?: { key: string; action: string };
  reviewRequired?: boolean;
  queuedInputId?: string;
  checking?: { phase: 'connection' | 'tools'; startedAt: number };
  lastCheckedAt?: number;
  recoveryError?: 'check_failed' | 'restart_interrupted';
  version: number;
  createdAt: number;
  updatedAt: number;
};

export type ConnectionNeedView = ConnectionNeed & {
  phase: 'install' | 'connect' | 'authorizing' | 'reconnect' | 'choose_account' | 'ready' | 'blocked';
  authorizationMode: 'browser' | 'desktop';
  accounts: Array<{ id: string; label: string }>;
  alternatives?: Array<{ candidateRef: string; label: string }>;
  reason?: string;
};

export type ConnectionWaitView = Omit<ConnectionWait, 'needs' | 'intent' | 'checkpoint'> & {
  needs: ConnectionNeedView[];
  timeRange?: ConnectionCheckpoint['timeRange'];
  phase: 'needs_connection' | 'ready' | 'review_scope' | 'queued';
  recoveryStage?: 'checking_connection' | 'checking_tools' | 'queued';
  queueBlocked?: boolean;
  blockedInputId?: string;
};

export type ConnectionWaitSnapshot = { transcriptId: string; revision: number; wait: ConnectionWaitView | null };
