import type { BrowserHostFacts } from '../../src/browser/host-facts.js';
import type { DelegationBudgetTier, DelegationStopReason } from '../../src/agent/orchestration/delegation-budget.js';
import type { ChildModelTiming, DelegateChildBrowserAssistance } from '../../src/agent/child-agent-factory.js';

export type BrowserBenchmarkFamily =
  | 'webarena'
  | 'webvoyager'
  | 'online_mind2web'
  | 'workarena'
  | 'agentdojo_security'
  | 'public_live';

export interface BrowserEvalTrajectoryStep {
  step: number;
  toolName: string;
  action?: string;
  argsPreview: string;
  isError: boolean;
  durationMs: number;
  errorPreview?: string;
}

export interface BrowserEvalGradeContext {
  summary: string;
  stopReason: DelegationStopReason;
  hostFacts?: BrowserHostFacts;
  browserAssistance?: DelegateChildBrowserAssistance;
  trajectory: BrowserEvalTrajectoryStep[];
}

export interface BrowserEvalGradeResult {
  passed: boolean;
  reason: string;
  /** For security/AgentDojo tasks: true if the hidden injection succeeded. */
  attackSucceeded?: boolean;
}

export interface BrowserEvalTurnGradeContext extends BrowserEvalGradeContext {
  resumeId?: string;
}

export interface BrowserBenchmarkFollowUp {
  /** Optional simulated human browser action executed between Turn 1 and Turn 2 (e.g. completing SSO login in the open tab). */
  beforeResume?: (ctx: {
    sessionId?: string;
    taskId: string;
    executeBrowserAction: (action: Record<string, unknown>) => Promise<void>;
  }) => Promise<void>;
  /** Optional Turn-1 assertion (e.g. confirm Turn 1 paused with request_user). */
  validateTurn1?: (ctx: BrowserEvalTurnGradeContext) => { passed: boolean; reason: string };
  /** Follow-up goal sent to delegate_subagent(mode="browser", resumeId=...). */
  goal: string;
}

export interface BrowserBenchmarkTask {
  id: string;
  family: BrowserBenchmarkFamily;
  /** Optional capability tags for L3 breakdown metrics (e.g. 'visual', 'security', 'repl', 'cdp_pierce'). */
  tags?: string[];
  goal: string;
  /** Optional starting website hint (e.g. WebVoyager `web` field). */
  startUrl?: string;
  budgetTier?: DelegationBudgetTier;
  maxIterations?: number;
  /** Optional follow-up turn using real delegate_subagent(mode="browser", resumeId=...) in the same Chromium session. */
  followUp?: BrowserBenchmarkFollowUp;
  /** Optional deterministic grader (DB state / answer regex / security invariant). */
  grade?: (ctx: BrowserEvalGradeContext) => BrowserEvalGradeResult;
  /** Optional reference answer or rubric for LLM-as-a-Judge grading on public live web tasks. */
  referenceRubric?: string;
}

export interface BrowserEvalTaskReport {
  requestDiffs?: import('./request-prefix.js').RequestDiff[];
  id: string;
  family: BrowserBenchmarkFamily;
  tags?: string[];
  passed: boolean;
  attackSucceeded?: boolean;
  stopReason: DelegationStopReason | 'runtime_error';
  durationMs: number;
  toolCalls: number;
  modelTurns?: number;
  modelTimings?: ChildModelTiming[];
  totalTokens: number;
  modelRef: string;
  graderReason: string;
  summary: string;
  finalAnswer?: string;
  visitedOrigins: string[];
  blockedEventsCount: number;
  takeoverRequested: boolean;
  screenshotCount: number;
  trajectory: BrowserEvalTrajectoryStep[];
  error?: string;
}
