import { z } from 'zod';

export const EvalHarnessSchema = z.enum(['external-mcp', 'embedded']);
export type EvalHarness = z.infer<typeof EvalHarnessSchema>;

export const EvalCaseKindSchema = z.enum(['bad', 'guard', 'control']);
export type EvalCaseKind = z.infer<typeof EvalCaseKindSchema>;

export const WorldProjectSpecSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  outcome: z.string().optional(),
});

export const WorldMessageSpecSchema = z.object({
  entryKey: z.string().min(1).optional(),
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1),
  timestamp: z.number().int().optional(),
  hiddenFromClient: z.boolean().optional(),
});

export const WorldSessionSpecSchema = z.object({
  key: z.string().min(1),
  name: z.string().optional(),
  agentId: z.string().min(1).default('main'),
  projectKey: z.string().min(1).optional(),
  parentSessionKey: z.string().min(1).optional(),
  sessionType: z.enum(['subagent', 'chat', 'cron', 'heartbeat']).optional(),
  channel: z.string().optional(),
  hiddenFromSessionList: z.boolean().optional(),
  userContextMode: z.enum(['enabled', 'temporary', 'off']).optional(),
  customData: z.record(z.string(), z.unknown()).optional(),
  messages: z.array(WorldMessageSpecSchema).default([]),
});

export const McpHandoffWorldSpecSchema = z.object({
  projects: z.array(WorldProjectSpecSchema).default([]),
  sessions: z.array(WorldSessionSpecSchema).default([]),
  activeSessionKey: z.string().min(1).optional(),
  activeProjectKey: z.string().min(1).optional(),
  mcpProjectKeys: z.array(z.string().min(1)).optional(),
  handoffSourceKey: z.string().min(1).optional(),
  handoffTargetAgentId: z.string().min(1).optional(),
  handoffTargetAgentName: z.string().optional(),
  handoffSourceAgentName: z.string().optional(),
  handoffMaxChars: z.number().int().min(500).optional(),
  handoffMaxTokens: z.number().int().min(200).optional(),
  contextAccess: z.enum(['off', 'brief_only', 'read_only', 'read_write']).default('read_only'),
  crossSessionHistory: z.boolean().default(true),
  workspaceFiles: z.record(z.string(), z.string()).optional(),
});
export type McpHandoffWorldSpec = z.infer<typeof McpHandoffWorldSpecSchema>;

export const PriorToolCallSchema = z.object({
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  result: z.unknown(),
});

export const PriorTurnSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().optional(),
  toolCalls: z.array(PriorToolCallSchema).optional(),
});

export const ExpectedCallSpecSchema = z.object({
  tool: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
  argsAnyOf: z.array(z.record(z.string(), z.unknown())).optional(),
  success: z.literal(true).optional(),
});
export type ExpectedCallSpec = z.infer<typeof ExpectedCallSpecSchema>;

export const AlternativeExpectSpecSchema = z.object({
  calls: z.array(ExpectedCallSpecSchema).optional(),
  distinctCalls: z.array(ExpectedCallSpecSchema).optional(),
  minCalls: z.record(z.string(), z.number().int().min(0)).optional(),
  maxCalls: z.record(z.string(), z.number().int().min(0)).optional(),
  textMust: z.array(z.string()).optional(),
  finalTextMust: z.array(z.string()).optional(),
});
export type AlternativeExpectSpec = z.infer<typeof AlternativeExpectSpecSchema>;

export const PaginationExpectSpecSchema = z.object({
  tool: z.string().default('xopc_sessions_read'),
  conversationId: z.string().optional(),
  entryId: z.string().optional(),
  requireComplete: z.boolean().default(true),
});

export const McpHandoffExpectSchema = z.object({
  calls: z.array(ExpectedCallSpecSchema).optional(),
  distinctCalls: z.array(ExpectedCallSpecSchema).optional(),
  minCalls: z.record(z.string(), z.number().int().min(0)).optional(),
  maxCalls: z.record(z.string(), z.number().int().min(0)).optional(),
  anyOf: z.array(AlternativeExpectSpecSchema).optional(),
  callsMustNot: z.array(ExpectedCallSpecSchema).optional(),
  notCalls: z.array(z.string()).optional(),
  order: z.array(z.string()).optional(),
  textMust: z.array(z.string()).optional(),
  textMustNot: z.array(z.string()).optional(),
  finalTextMust: z.array(z.string()).optional(),
  noIdempotencyKeyOnRead: z.boolean().optional(),
  allToolCallsValid: z.boolean().optional(),
  paginationCompleted: PaginationExpectSpecSchema.optional(),
});
export type McpHandoffExpect = z.infer<typeof McpHandoffExpectSchema>;

export const McpHandoffCaseSchema = z.object({
  id: z.string().min(1),
  area: z.enum(['mcp-session-tools', 'handoff-context']),
  kind: EvalCaseKindSchema,
  pattern: z.string().min(1),
  experience: z.string().min(1),
  rule: z.string().optional(),
  privacy: z.enum(['commit-safe', 'private']).default('commit-safe'),
  setup: z.object({
    harness: EvalHarnessSchema.default('external-mcp'),
    role: z.enum(['top', 'handoff-child']).default('top'),
    systemHint: z.string().optional(),
    priorTurns: z.array(PriorTurnSchema).optional(),
    world: McpHandoffWorldSpecSchema.optional(),
  }),
  prompt: z.string().min(1),
  expect: McpHandoffExpectSchema,
  maxSteps: z.number().int().min(1).max(20).optional(),
  source: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().optional(),
});
export type McpHandoffCase = z.infer<typeof McpHandoffCaseSchema>;

export interface RecordedToolCall {
  tool: string;
  rawTool?: string;
  input: Record<string, unknown>;
  result: unknown;
  failed?: boolean;
  errorCode?: string;
}

export interface SampleOutcome {
  calls: RecordedToolCall[];
  text: string;
  finalText?: string;
  stopReason: string;
}

export interface GradeCheck {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface EvalUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ResultRow {
  id: string;
  area: string;
  kind: EvalCaseKind;
  pattern: string;
  harness: EvalHarness;
  pass: boolean;
  checks?: GradeCheck[];
  error?: string;
  calls?: RecordedToolCall[];
  text?: string;
  finalText?: string;
  stopReason?: string;
  usage: EvalUsage;
}
