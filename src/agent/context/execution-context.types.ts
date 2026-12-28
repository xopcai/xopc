import type { KnowledgeReadPolicy } from '../../user-context/domain.js';
import type { DeepRecallResult } from './deep-recall.js';

export type RuleEnforcementLevel = 'prompt' | 'planner' | 'tool_gate';

export interface ExecutionRule {
  id: string;
  statement: string;
  priority: number;
  enforcementLevel: RuleEnforcementLevel;
  conditions: Record<string, unknown>;
}

export interface ExecutionGoal {
  id: string;
  title: string;
  desiredOutcome: string;
  status: string;
  usage: 'confirmed' | 'working_assumption';
  declaredImportance?: number;
  targetAt?: number;
}

export interface ExecutionPriority {
  id: string;
  targetType: string;
  targetId: string;
  rank: 'primary' | 'secondary' | 'background';
  urgency: number;
  validTo: number;
}

export interface ExecutionContext {
  traceId: string;
  recall?: DeepRecallResult;
  asOf: number;
  query: string;
  rules: ExecutionRule[];
  goals: ExecutionGoal[];
  priorities: ExecutionPriority[];
}

export interface ExecutionContextRequest {
  agentId: string;
  workspaceId: string;
  projectId?: string;
  conversationId: string;
  query: string;
  asOf?: number;
  includeUserModel?: boolean;
  includeKnowledge?: boolean;
  maxKnowledge?: number;
  knowledgePolicy?: KnowledgeReadPolicy;
}
