import { z } from 'zod';
import type { EndpointToolDescriptor } from './index.js';

export const desktopCodingDriverSchema = z.enum(['claude', 'codex']);
export type DesktopCodingDriver = z.infer<typeof desktopCodingDriverSchema>;

export const desktopCodingPermissionModeSchema = z.enum(['plan', 'auto_edit', 'default']);
export type DesktopCodingPermissionMode = z.infer<typeof desktopCodingPermissionModeSchema>;

export const desktopCodingJobStatusSchema = z.enum([
  'running',
  'waiting_permission',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'unknown',
]);
export type DesktopCodingJobStatus = z.infer<typeof desktopCodingJobStatusSchema>;

export const DESKTOP_CODING_READ_POLICY_ID = 'device.desktop-coding-read' as const;
export const DESKTOP_CODING_WRITE_POLICY_ID = 'device.desktop-coding-write' as const;

const uuidSchema = {
  type: 'string',
  pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',
} as const;

const jsonOutputEnvelope = (resultSchema: Record<string, unknown>) => ({
  type: 'array',
  minItems: 1,
  maxItems: 1,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['type', 'value'],
    properties: {
      type: { const: 'json' },
      value: {
        oneOf: [
          {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'error'],
            properties: {
              ok: { const: false },
              error: { type: 'string', maxLength: 160 },
              message: { type: 'string', maxLength: 1000 },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['ok', 'result'],
            properties: {
              ok: { const: true },
              result: resultSchema,
            },
          },
        ],
      },
    },
  },
});

export function desktopCodingDescriptors(): EndpointToolDescriptor[] {
  const probe: EndpointToolDescriptor = {
    name: 'desktop.coding.probe',
    title: 'Probe local coding CLI agents',
    description:
      'Reports locally installed coding CLI agents (such as claude or codex) available on the desktop host without exposing any credentials.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['agents'],
      properties: {
        agents: {
          type: 'array',
          maxItems: 8,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'available'],
            properties: {
              id: { enum: ['claude', 'codex'] },
              available: { type: 'boolean' },
              version: { type: 'string', maxLength: 120 },
            },
          },
        },
      },
    }),
    policyId: DESKTOP_CODING_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-read'],
    timeoutMs: 25_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const start: EndpointToolDescriptor = {
    name: 'desktop.coding.start',
    title: 'Start durable local coding agent job',
    description:
      'Starts a durable asynchronous local coding agent session (Claude Code or Codex) inside a dev_exec mounted project with allowCodingAgent enabled. Returns a jobId immediately for progress streaming and remote permission handling.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'projectId', 'driver', 'prompt'],
      properties: {
        jobId: uuidSchema,
        projectId: uuidSchema,
        driver: { enum: ['claude', 'codex'] },
        prompt: { type: 'string', minLength: 1, maxLength: 32_768 },
        resumeSessionId: { type: 'string', minLength: 1, maxLength: 200 },
        permissionMode: { enum: ['plan', 'auto_edit', 'default'] },
        model: { type: 'string', maxLength: 120 },
        isolateWorktree: { type: 'boolean' },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'driver', 'status', 'projectId', 'startedAt'],
      properties: {
        jobId: uuidSchema,
        driver: { enum: ['claude', 'codex'] },
        status: { enum: ['running', 'waiting_permission', 'cancelling', 'completed', 'failed', 'cancelled', 'unknown'] },
        projectId: uuidSchema,
        worktreeBranch: { type: 'string', maxLength: 160 },
        gitBaselineSha: { type: 'string', maxLength: 64 },
        startedAt: { type: 'integer', minimum: 0 },
      },
    }),
    policyId: DESKTOP_CODING_WRITE_POLICY_ID,
    sensitivity: 'private',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-exec'],
    timeoutMs: 30_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };

  const status: EndpointToolDescriptor = {
    name: 'desktop.coding.status',
    title: 'Poll durable local coding agent job status',
    description:
      'Returns incremental streaming events, pending remote permission prompts, git diff summary, and final output for a local coding agent job.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['jobId'],
      properties: {
        jobId: uuidSchema,
        sinceSeq: { type: 'integer', minimum: 0 },
        waitMs: { type: 'integer', minimum: 0, maximum: 20_000 },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'driver', 'status', 'events', 'nextSeq'],
      properties: {
        jobId: uuidSchema,
        driver: { enum: ['claude', 'codex'] },
        status: { enum: ['running', 'waiting_permission', 'cancelling', 'completed', 'failed', 'cancelled', 'unknown'] },
        nextSeq: { type: 'integer', minimum: 0 },
        latestSeq: { type: 'integer', minimum: 0 },
        hasMore: { type: 'boolean' },
        events: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['seq', 'ts', 'kind', 'text'],
            properties: {
              seq: { type: 'integer', minimum: 0 },
              ts: { type: 'integer', minimum: 0 },
              kind: { enum: ['status', 'text', 'tool_start', 'tool_result', 'permission_request', 'error'] },
              text: { type: 'string', maxLength: 2_048 },
              toolName: { type: 'string', maxLength: 120 },
            },
          },
        },
        pendingPermission: {
          type: 'object',
          additionalProperties: false,
          required: ['requestId', 'toolName', 'summary', 'argsHash', 'expiresAt'],
          properties: {
            argsHash: { type: 'string', maxLength: 128 },
            expiresAt: { type: 'integer', minimum: 0 },
            requestId: { type: 'string', maxLength: 160 },
            toolName: { type: 'string', maxLength: 120 },
            summary: { type: 'string', maxLength: 1_000 },
          },
        },
        externalSessionId: { type: 'string', maxLength: 200 },
        worktreeBranch: { type: 'string', maxLength: 160 },
        summary: { type: 'string', maxLength: 16_384 },
        gitDiffStat: { type: 'string', maxLength: 8_192 },
        changedFiles: {
          type: 'array',
          maxItems: 100,
          items: { type: 'string', maxLength: 512 },
        },
        error: { type: 'string', maxLength: 1_000 },
        finishedAt: { type: 'integer', minimum: 0 },
        cancelReceipt: {
          type: 'object',
          additionalProperties: false,
          required: ['confirmed', 'requestedAt'],
          properties: {
            confirmed: { type: 'boolean' },
            requestedAt: { type: 'integer', minimum: 0 },
            confirmedAt: { type: 'integer', minimum: 0 },
            signal: { type: 'string', maxLength: 32 },
            exitCode: { type: ['integer', 'null'] },
          },
        },
      },
    }),
    policyId: DESKTOP_CODING_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-read'],
    timeoutMs: 25_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const control: EndpointToolDescriptor = {
    name: 'desktop.coding.control',
    title: 'Control durable local coding agent job',
    description:
      'Cancels a running local coding agent job or delivers an explicit approve/deny decision for a pending permission request.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'action'],
      properties: {
        jobId: uuidSchema,
        action: { enum: ['cancel', 'approve_permission', 'deny_permission'] },
        approvedAt: { type: 'integer', minimum: 0 },
        signature: { type: 'string', maxLength: 256 },
        requestId: { type: 'string', maxLength: 160 },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'status', 'applied'],
      properties: {
        jobId: uuidSchema,
        status: { enum: ['running', 'waiting_permission', 'cancelling', 'completed', 'failed', 'cancelled', 'unknown'] },
        applied: { type: 'boolean' },
        cancelReceipt: {
          type: 'object',
          additionalProperties: false,
          required: ['confirmed', 'requestedAt'],
          properties: {
            confirmed: { type: 'boolean' },
            requestedAt: { type: 'integer', minimum: 0 },
            confirmedAt: { type: 'integer', minimum: 0 },
            signal: { type: 'string', maxLength: 32 },
            exitCode: { type: ['integer', 'null'] },
          },
        },
      },
    }),
    policyId: DESKTOP_CODING_WRITE_POLICY_ID,
    sensitivity: 'private',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-exec'],
    timeoutMs: 15_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };

  const diff: EndpointToolDescriptor = {
    name: 'desktop.coding.diff',
    title: 'Inspect local coding agent git diff',
    description:
      'Returns the unified git diff and changed files produced by a local coding agent job (including isolated worktree branches).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['jobId'],
      properties: {
        jobId: uuidSchema,
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'diff', 'truncated'],
      properties: {
        jobId: uuidSchema,
        worktreeBranch: { type: 'string', maxLength: 160 },
        gitDiffStat: { type: 'string', maxLength: 8_192 },
        diff: { type: 'string', maxLength: 65_536 },
        truncated: { type: 'boolean' },
        changedFiles: {
          type: 'array',
          maxItems: 100,
          items: { type: 'string', maxLength: 512 },
        },
      },
    }),
    policyId: DESKTOP_CODING_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-read'],
    timeoutMs: 15_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const finalize: EndpointToolDescriptor = {
    name: 'desktop.coding.finalize',
    title: 'Finalize local coding agent worktree',
    description:
      'Merges a completed local coding agent worktree branch into the repository current branch, keeps the branch while removing the temporary worktree, or discards the worktree and branch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'action', 'signature', 'approvedAt'],
      properties: {
        jobId: uuidSchema,
        signature: { type: 'string', pattern: '^[0-9a-f]{64}$' },
        approvedAt: { type: 'integer', minimum: 1 },
        action: { enum: ['merge_to_current', 'keep_branch', 'discard'] },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['jobId', 'action', 'applied'],
      properties: {
        jobId: uuidSchema,
        action: { enum: ['merge_to_current', 'keep_branch', 'discard'] },
        applied: { type: 'boolean' },
        branch: { type: 'string', maxLength: 160 },
        message: { type: 'string', maxLength: 1_000 },
      },
    }),
    policyId: DESKTOP_CODING_WRITE_POLICY_ID,
    sensitivity: 'private',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-exec'],
    timeoutMs: 30_000,
    maxConcurrency: 1,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };

  const listJobs: EndpointToolDescriptor = {
    name: 'desktop.coding.list',
    title: 'List persisted local coding jobs for reconciliation',
    description:
      'Lists active and recently persisted local coding jobs on the desktop host so reconnecting control planes can reconcile status and event sequences.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        activeOnly: { type: 'boolean' },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['jobs'],
      properties: {
        jobs: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['jobId', 'projectId', 'driver', 'status', 'nextSeq', 'startedAt'],
            properties: {
              jobId: uuidSchema,
              projectId: uuidSchema,
              projectLabel: { type: 'string', maxLength: 120 },
              driver: { enum: ['claude', 'codex'] },
              status: { enum: ['running', 'waiting_permission', 'cancelling', 'completed', 'failed', 'cancelled', 'unknown'] },
              nextSeq: { type: 'integer', minimum: 0 },
        latestSeq: { type: 'integer', minimum: 0 },
        hasMore: { type: 'boolean' },
              worktreeBranch: { type: 'string', maxLength: 160 },
              startedAt: { type: 'integer', minimum: 0 },
              finishedAt: { type: 'integer', minimum: 0 },
              error: { type: 'string', maxLength: 1_000 },
            },
          },
        },
      },
    }),
    policyId: DESKTOP_CODING_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-coding-read'],
    timeoutMs: 15_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  return [probe, start, status, control, diff, finalize, listJobs];
}
