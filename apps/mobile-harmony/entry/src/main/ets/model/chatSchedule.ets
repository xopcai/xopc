export type XopcChatScheduleMode = 'watch' | 'direct';

export type XopcChatScheduleStatus =
  | 'draft'
  | 'active'
  | 'paused'
  | 'completed'
  | 'expired'
  | 'failed'
  | 'cancelled';

export type XopcChatScheduleRunStatus =
  | 'running'
  | 'succeeded'
  | 'noop'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export type XopcChatScheduleDecision = 'noop' | 'dispatch' | 'stop';

export type XopcChatScheduleSkipReason =
  | 'active_run'
  | 'queued_inputs'
  | 'awaiting_clarification'
  | 'awaiting_secret'
  | 'session_blocked';

export interface XopcChatScheduleRule {
  kind: 'interval' | 'cron';
  everyMs?: number;
  anchorMs?: number;
  expr?: string;
  tz?: string;
}

export interface XopcChatScheduleIntervalRule extends XopcChatScheduleRule {
  kind: 'interval';
  everyMs: number;
  anchorMs?: number;
}

export interface XopcChatScheduleCronRule extends XopcChatScheduleRule {
  kind: 'cron';
  expr: string;
  tz?: string;
}

export interface XopcChatSchedule {
  id: string;
  conversationId: string;
  transcriptId: string;
  mode: XopcChatScheduleMode;
  status: XopcChatScheduleStatus;
  prompt: string;
  watchPrompt?: string;
  watcherState?: string;
  watcherAgentId?: string;
  watcherModel?: string;
  schedule: XopcChatScheduleRule;
  stopCondition?: string;
  busyPolicy: 'skip';
  maxRuns?: number | null;
  runCount: number;
  skipCount: number;
  consecutiveFailures: number;
  maxConsecutiveFailures: number;
  expiresAtMs?: number | null;
  nextRunAtMs?: number | null;
  lastRunAtMs?: number | null;
  lastRunStatus?: string | null;
  stoppedReason?: string | null;
  stoppedEvidence?: string | null;
  stoppedBy?: string | null;
  stoppedAtMs?: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface XopcChatScheduleRun {
  id: string;
  scheduleId: string;
  conversationId: string;
  roundNumber: number;
  status: XopcChatScheduleRunStatus;
  decision?: XopcChatScheduleDecision;
  skipReason?: XopcChatScheduleSkipReason;
  sessionInputId?: string;
  agentRunId?: string;
  stoppedSchedule: boolean;
  stopReason?: string;
  stopEvidence?: string;
  watcherSummary?: string;
  summary?: string;
  error?: string;
  triggeredAtMs: number;
  finishedAtMs?: number;
}

export interface XopcChatScheduleState {
  conversationId: string;
  schedule: XopcChatSchedule | null;
  draft: XopcChatSchedule | null;
  runs: XopcChatScheduleRun[];
}

export interface XopcChatScheduleCreateInput {
  mode: XopcChatScheduleMode;
  prompt: string;
  watchPrompt?: string;
  watcherAgentId?: string;
  watcherModel?: string;
  schedule: XopcChatScheduleIntervalRule | XopcChatScheduleCronRule;
  stopCondition?: string;
  maxRuns?: number | null;
  maxConsecutiveFailures?: number;
  expiresInHours?: number | null;
}

export interface XopcChatScheduleUpdateInput {
  mode?: XopcChatScheduleMode;
  prompt?: string;
  watchPrompt?: string | null;
  watcherAgentId?: string | null;
  watcherModel?: string | null;
  schedule?: XopcChatScheduleIntervalRule | XopcChatScheduleCronRule;
  stopCondition?: string | null;
  maxRuns?: number | null;
  maxConsecutiveFailures?: number;
  expiresInHours?: number | null;
  status?: 'active' | 'paused' | 'completed' | 'cancelled';
  stoppedReason?: string;
}

export interface XopcChatScheduleErrorBody {
  code?: string;
  message?: string;
}

export interface XopcChatScheduleApiEnvelope<T> {
  ok: boolean;
  payload?: T;
  error?: XopcChatScheduleErrorBody;
}

export interface XopcChatScheduleMutationPayload {
  schedule: XopcChatSchedule;
  state: XopcChatScheduleState;
}

export interface XopcChatScheduleDeletePayload {
  deleted: boolean;
  state: XopcChatScheduleState;
}

export interface XopcChatScheduleTriggerResult {
  triggered: boolean;
  skipReason?: XopcChatScheduleSkipReason;
  run?: XopcChatScheduleRun;
  state?: XopcChatScheduleState;
}

export interface XopcChatScheduleRealtimeEvent {
  conversationId: string;
  schedule?: XopcChatSchedule | null;
  draft?: XopcChatSchedule | null;
  latestRun?: XopcChatScheduleRun | null;
}

export interface XopcChatScheduleProposal {
  scheduleId: string;
  conversationId: string;
  mode: XopcChatScheduleMode;
  prompt: string;
  watchPrompt?: string;
  watcherAgentId?: string;
  watcherModel?: string;
  schedule: XopcChatScheduleRule;
  stopCondition?: string;
  maxRuns?: number | null;
  expiresInHours?: number | null;
  missingDetails?: string[];
  hasBaseline?: boolean;
}

export interface XopcChatSchedulePrefill {
  scheduleId?: string;
  mode?: XopcChatScheduleMode;
  prompt?: string;
  watchPrompt?: string;
  watcherAgentId?: string;
  watcherModel?: string;
  schedule?: XopcChatScheduleRule;
  stopCondition?: string;
  maxRuns?: number | null;
  expiresInHours?: number | null;
}
