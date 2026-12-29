import { z } from 'zod';

export const AssistantOrchestrationConfigSchema = z.object({
  /** Allow connected external coding agents (Claude Code / Codex / AGY) as Ada background TaskRun workers. */
  externalTaskWorkersEnabled: z.boolean().default(true),
  /** Surface external agent approval & question prompts to Ada's main conversation as unified HITL waits. */
  externalDelegatedHitlEnabled: z.boolean().default(true),
  /** Enable Ada Voice Relay for delegated task results (falls back deterministically on timeout/error). */
  resultVoiceRelayEnabled: z.boolean().default(true),
  /** Timeout budget (ms) for Ada Voice Relay before falling back to deterministic summary. */
  resultVoiceRelayTimeoutMs: z.number().int().min(1_000).max(30_000).default(6_000),
  /** Automatic Git worktree isolation for concurrent/background coding runs. */
  worktreeIsolation: z.enum(['auto', 'always', 'off']).default('auto'),
  /** Emit a deterministic localized opening acknowledgement when Ada submits a task without visible prose. */
  engineeredOpeningEnabled: z.boolean().default(true),
  /** Allow long-waiting external agent HITL prompts to park & resume across restarts via nativeSessionId. */
  externalParkedResumeEnabled: z.boolean().default(true),
  /** Milliseconds to hold a live external agent process before parking an unanswered HITL wait. */
  externalSoftSuspendMs: z.number().int().min(5_000).max(600_000).default(90_000),
  /** Milliseconds without meaningful worker progress before marking a running task as possibly stalled. */
  stallProgressIdleMs: z.number().int().min(30_000).max(3_600_000).default(180_000),
}).strict().prefault({});

export type AssistantOrchestrationConfig = z.infer<typeof AssistantOrchestrationConfigSchema>;

export const AssistantConfigSchema = z.object({
  orchestration: AssistantOrchestrationConfigSchema,
}).strict().prefault({});

export type AssistantConfig = z.infer<typeof AssistantConfigSchema>;

export const DEFAULT_ASSISTANT_ORCHESTRATION_CONFIG: AssistantOrchestrationConfig =
  AssistantOrchestrationConfigSchema.parse({});

export function resolveAssistantOrchestrationConfig(
  cfg: { assistant?: AssistantConfig } | undefined,
): AssistantOrchestrationConfig {
  return cfg?.assistant?.orchestration ?? DEFAULT_ASSISTANT_ORCHESTRATION_CONFIG;
}
