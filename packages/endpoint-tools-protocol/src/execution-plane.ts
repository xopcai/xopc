import { z } from 'zod';
import { desktopProjectPermissionTierSchema } from './project-mount.js';
import { desktopCodingDriverSchema } from './coding-agent.js';

export const EXECUTION_PLANE_PROTOCOL_VERSION = 1 as const;
export const EXECUTION_PLANE_MIN_PROTOCOL_VERSION = 1 as const;
export const EXECUTION_PLANE_CAPABILITY = 'execution.plane.v1' as const;

export const executionDeviceLifecycleSchema = z.enum([
  'online',
  'standby',
  'waking',
  'paused',
  'screen_locked',
  'offline',
]);
export type ExecutionDeviceLifecycle = z.infer<typeof executionDeviceLifecycleSchema>;

export const executionUnattendedModeSchema = z.enum(['locked_block', 'locked_projects_only']);
export type ExecutionUnattendedMode = z.infer<typeof executionUnattendedModeSchema>;

export const executionCapabilitySchema = z.enum([
  'read',
  'edit',
  'exec',
  'coding_agent',
  'browser',
  'worktree_delivery',
]);
export type ExecutionCapability = z.infer<typeof executionCapabilitySchema>;

export const executionWorkspaceSchema = z.strictObject({
  workspaceId: z.string().min(1).max(160),
  deviceId: z.string().min(1).max(160),
  label: z.string().min(1).max(120),
  tier: desktopProjectPermissionTierSchema,
  allowCodingAgent: z.boolean().default(false),
  isolateWorktree: z.boolean().default(true),
  gitBranch: z.string().max(120).optional(),
  summary: z.string().max(4_096).optional(),
});
export type ExecutionWorkspace = z.infer<typeof executionWorkspaceSchema>;

export const executionDeviceSchema = z.strictObject({
  deviceId: z.string().min(1).max(160),
  endpointId: z.string().min(1).max(160).optional(),
  principalId: z.string().min(1).max(160).optional(),
  kind: z.enum(['sandbox', 'desktop', 'mobile', 'browser', 'bridge', 'web']),
  displayName: z.string().min(1).max(120),
  platform: z.string().min(1).max(80),
  lifecycle: executionDeviceLifecycleSchema,
  attached: z.boolean(),
  paused: z.boolean().default(false),
  screenLocked: z.boolean().default(false),
  unattendedMode: executionUnattendedModeSchema.default('locked_block'),
  chromeConnected: z.boolean().default(false),
  chromeTabsCount: z.number().int().nonnegative().default(0),
  codingAgents: z.array(desktopCodingDriverSchema).max(8).default([]),
  capabilities: z.array(executionCapabilitySchema).max(16).default([]),
  workspaces: z.array(executionWorkspaceSchema).max(32).default([]),
});
export type ExecutionDevice = z.infer<typeof executionDeviceSchema>;

export const executionJobKindSchema = z.enum(['command', 'coding_agent']);
export type ExecutionJobKind = z.infer<typeof executionJobKindSchema>;

export const executionJobStatusSchema = z.enum([
  'created',
  'awaiting_approval',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'unknown',
]);
export type ExecutionJobStatus = z.infer<typeof executionJobStatusSchema>;

export const executionJobDeliveryStateSchema = z.enum([
  'none',
  'ready_for_review',
  'merged',
  'branch_kept',
  'discarded',
]);
export type ExecutionJobDeliveryState = z.infer<typeof executionJobDeliveryStateSchema>;

export const executionJobEventKindSchema = z.enum([
  'status',
  'step',
  'text',
  'tool_start',
  'tool_result',
  'approval_requested',
  'approval_resolved',
  'cancel_requested',
  'cancel_confirmed',
  'error',
]);
export type ExecutionJobEventKind = z.infer<typeof executionJobEventKindSchema>;

export const executionJobEventSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  ts: z.number().int().nonnegative(),
  kind: executionJobEventKindSchema,
  text: z.string().max(4_096),
  toolName: z.string().max(120).optional(),
  approvalId: z.string().max(160).optional(),
});
export type ExecutionJobEvent = z.infer<typeof executionJobEventSchema>;

export const executionJobCancelReceiptSchema = z.strictObject({
  confirmed: z.boolean(),
  requestedAt: z.number().int().nonnegative(),
  confirmedAt: z.number().int().nonnegative().optional(),
  signal: z.string().max(32).optional(),
  exitCode: z.number().int().nullable().optional(),
  reason: z.string().max(500).optional(),
});
export type ExecutionJobCancelReceipt = z.infer<typeof executionJobCancelReceiptSchema>;

export const executionApprovalActionSchema = z.enum([
  'project_exec',
  'coding_agent_tool',
]);
export type ExecutionApprovalAction = z.infer<typeof executionApprovalActionSchema>;

export const executionApprovalDecisionSchema = z.enum(['pending', 'approved', 'denied', 'expired']);
export type ExecutionApprovalDecision = z.infer<typeof executionApprovalDecisionSchema>;

export const executionApprovalSchema = z.strictObject({
  approvalId: z.string().min(1).max(160),
  jobId: z.string().min(1).max(160).optional(),
  deviceId: z.string().min(1).max(160),
  workspaceId: z.string().min(1).max(160).optional(),
  action: executionApprovalActionSchema,
  toolName: z.string().max(120).optional(),
  summary: z.string().min(1).max(1_000),
  argsHash: z.string().max(128).optional(),
  decision: executionApprovalDecisionSchema,
  requestedAt: z.number().int().nonnegative(),
  resolvedAt: z.number().int().nonnegative().optional(),
  expiresAt: z.number().int().nonnegative().optional(),
});
export type ExecutionApproval = z.infer<typeof executionApprovalSchema>;

export const executionJobDeliverySchema = z.strictObject({
  state: executionJobDeliveryStateSchema,
  worktreeBranch: z.string().max(160).optional(),
  gitBaselineSha: z.string().max(64).optional(),
  gitDiffStat: z.string().max(8_192).optional(),
  changedFiles: z.array(z.string().max(512)).max(200).optional(),
  finalizedAt: z.number().int().nonnegative().optional(),
  message: z.string().max(1_000).optional(),
});
export type ExecutionJobDelivery = z.infer<typeof executionJobDeliverySchema>;

export const executionJobSchema = z.strictObject({
  jobId: z.string().min(1).max(160),
  conversationId: z.string().min(1).max(160).optional(),
  runId: z.string().min(1).max(160).optional(),
  kind: executionJobKindSchema,
  driver: desktopCodingDriverSchema.optional(),
  title: z.string().min(1).max(240),
  deviceId: z.string().min(1).max(160),
  deviceName: z.string().min(1).max(120),
  endpointId: z.string().min(1).max(160).optional(),
  workspaceId: z.string().min(1).max(160).optional(),
  workspaceLabel: z.string().max(120).optional(),
  externalSessionId: z.string().max(200).optional(),
  status: executionJobStatusSchema,
  nextSeq: z.number().int().nonnegative(),
  remoteNextSeq: z.number().int().nonnegative().optional(),
  events: z.array(executionJobEventSchema).max(400),
  pendingApproval: executionApprovalSchema.optional(),
  cancelReceipt: executionJobCancelReceiptSchema.optional(),
  cancelPending: z.boolean().optional(),
  delivery: executionJobDeliverySchema,
  summary: z.string().max(16_384).optional(),
  error: z.string().max(2_000).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  startedAt: z.number().int().nonnegative().optional(),
  finishedAt: z.number().int().nonnegative().optional(),
});
export type ExecutionJob = z.infer<typeof executionJobSchema>;

export const executionPlaneCompatibilitySchema = z.strictObject({
  control: z.boolean(),
  version: z.number().int().positive(),
  minVersion: z.number().int().positive(),
  capabilities: z.array(z.string().min(1).max(120)).max(32),
});
export type ExecutionPlaneCompatibility = z.infer<typeof executionPlaneCompatibilitySchema>;

const TERMINAL_JOB_STATUSES: ReadonlySet<ExecutionJobStatus> = new Set([
  'succeeded',
  'failed',
  'cancelled',
]);

const ALLOWED_JOB_TRANSITIONS: Record<ExecutionJobStatus, ReadonlySet<ExecutionJobStatus>> = {
  created: new Set(['awaiting_approval', 'running', 'succeeded', 'cancelling', 'failed', 'unknown']),
  awaiting_approval: new Set(['running', 'cancelling', 'succeeded', 'failed', 'unknown']),
  running: new Set(['awaiting_approval', 'cancelling', 'succeeded', 'failed', 'unknown']),
  cancelling: new Set(['cancelled', 'succeeded', 'failed', 'unknown']),
  succeeded: new Set([]),
  failed: new Set([]),
  cancelled: new Set([]),
  unknown: new Set(['running', 'awaiting_approval', 'cancelling', 'succeeded', 'failed', 'cancelled']),
};

export function isTerminalExecutionJobStatus(status: ExecutionJobStatus): boolean {
  return TERMINAL_JOB_STATUSES.has(status);
}

export function canTransitionExecutionJobStatus(
  from: ExecutionJobStatus,
  to: ExecutionJobStatus,
): boolean {
  if (from === to) return true;
  return ALLOWED_JOB_TRANSITIONS[from].has(to);
}

const EXECUTABLE_DESKTOP_CAPABILITIES: ReadonlySet<ExecutionCapability> = new Set([
  'read',
  'edit',
  'exec',
  'coding_agent',
]);

/**
 * Returns true when a desktop endpoint exposes remote execution capabilities
 * (project mounts or coding agents) rather than local-only shell utilities.
 */
export function isExecutableDesktopDevice(
  device: Pick<ExecutionDevice, 'kind' | 'capabilities' | 'workspaces'>,
): boolean {
  return device.kind === 'desktop'
    && (device.workspaces.length > 0
      || device.capabilities.some((cap) => EXECUTABLE_DESKTOP_CAPABILITIES.has(cap)));
}

export function supportsExecutionPlane(raw: unknown): boolean {
  const parsed = executionPlaneCompatibilitySchema.safeParse(raw);
  return parsed.success && parsed.data.version >= EXECUTION_PLANE_MIN_PROTOCOL_VERSION
    && parsed.data.minVersion <= EXECUTION_PLANE_PROTOCOL_VERSION
    && parsed.data.capabilities.includes(EXECUTION_PLANE_CAPABILITY);
}
