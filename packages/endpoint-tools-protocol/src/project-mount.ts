import { z } from 'zod';
import type { EndpointToolDescriptor } from './index.js';

export const desktopProjectPermissionTierSchema = z.enum(['read_only', 'code_edit', 'dev_exec']);
export type DesktopProjectPermissionTier = z.infer<typeof desktopProjectPermissionTierSchema>;

export const desktopProjectMountSummarySchema = z.strictObject({
  id: z.string().uuid(),
  label: z.string().min(1).max(120),
  tier: desktopProjectPermissionTierSchema,
  allowCodingAgent: z.boolean().optional(),
  isolateWorktree: z.boolean().optional(),
  gitBranch: z.string().max(120).optional(),
  summary: z.string().max(4_096).optional(),
});
export type DesktopProjectMountSummary = z.infer<typeof desktopProjectMountSummarySchema>;

export const DESKTOP_PROJECT_READ_POLICY_ID = 'device.desktop-project-read' as const;
export const DESKTOP_PROJECT_WRITE_POLICY_ID = 'device.desktop-project-write' as const;

export const DESKTOP_PROJECT_MAX_TEXT_BYTES = 65_536;
export const DESKTOP_PROJECT_MAX_OUTPUT_BYTES = 24_576;

const projectIdSchema = {
  type: 'string',
  pattern: '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$',
} as const;
const relPathSchema = { type: 'string', maxLength: 4096 } as const;
const sha256Schema = { type: 'string', pattern: '^[a-f0-9]{64}$' } as const;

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

export function desktopProjectDescriptors(): EndpointToolDescriptor[] {
  const listMounts: EndpointToolDescriptor = {
    name: 'desktop.project.list_mounts',
    title: 'List authorized local project folders',
    description:
      'Returns all local project folders currently authorized by the desktop user for Cloud Companion access, including each projectId, label, permission tier (read_only, code_edit, dev_exec), and git branch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['projects'],
      properties: {
        projects: {
          type: 'array',
          maxItems: 20,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['id', 'label', 'tier'],
            properties: {
              id: projectIdSchema,
              label: { type: 'string', maxLength: 120 },
              tier: { enum: ['read_only', 'code_edit', 'dev_exec'] },
              allowCodingAgent: { type: 'boolean' },
              isolateWorktree: { type: 'boolean' },
              gitBranch: { type: 'string', maxLength: 120 },
              summary: { type: 'string', maxLength: 4096 },
            },
          },
        },
      },
    }),
    policyId: DESKTOP_PROJECT_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-read'],
    timeoutMs: 30_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const listDir: EndpointToolDescriptor = {
    name: 'desktop.project.list',
    title: 'List files in an authorized local project',
    description:
      'Lists directory entries inside an authorized desktop project folder. Paths cannot escape the project root and sensitive credential files are hidden.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: projectIdSchema,
        relativePath: relPathSchema,
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['entries', 'truncated'],
      properties: {
        entries: {
          type: 'array',
          maxItems: 200,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'kind'],
            properties: {
              name: { type: 'string', maxLength: 255 },
              kind: { enum: ['file', 'directory'] },
              size: { type: 'integer', minimum: 0 },
            },
          },
        },
        truncated: { type: 'boolean' },
      },
    }),
    policyId: DESKTOP_PROJECT_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-read'],
    timeoutMs: 30_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const readFile: EndpointToolDescriptor = {
    name: 'desktop.project.read',
    title: 'Read a text file in an authorized local project',
    description:
      'Reads UTF-8 text (up to 64 KiB) from an authorized desktop project folder and returns its SHA-256 content version for optimistic editing. Sensitive secret files (.env, private keys, credentials) are blocked locally.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'relativePath'],
      properties: {
        projectId: projectIdSchema,
        relativePath: relPathSchema,
        startLine: { type: 'integer', minimum: 1, maximum: 500_000 },
        endLine: { type: 'integer', minimum: 1, maximum: 500_000 },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['version', 'bytes', 'text', 'totalLines', 'truncated'],
      properties: {
        version: sha256Schema,
        bytes: { type: 'integer', minimum: 0 },
        text: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_TEXT_BYTES },
        totalLines: { type: 'integer', minimum: 0 },
        truncated: { type: 'boolean' },
      },
    }),
    policyId: DESKTOP_PROJECT_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-read'],
    timeoutMs: 30_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const grepProject: EndpointToolDescriptor = {
    name: 'desktop.project.grep',
    title: 'Search code in an authorized local project',
    description:
      'Searches text or regex patterns across an authorized desktop project folder using ripgrep (respecting .gitignore and skipping secret files).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'query'],
      properties: {
        projectId: projectIdSchema,
        query: { type: 'string', minLength: 1, maxLength: 500 },
        relativePath: relPathSchema,
        regex: { type: 'boolean' },
        caseSensitive: { type: 'boolean' },
        maxMatches: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['matches', 'truncated'],
      properties: {
        matches: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['path', 'line', 'text'],
            properties: {
              path: { type: 'string', maxLength: 1024 },
              line: { type: 'integer', minimum: 1 },
              text: { type: 'string', maxLength: 512 },
            },
          },
        },
        truncated: { type: 'boolean' },
      },
    }),
    policyId: DESKTOP_PROJECT_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-read'],
    timeoutMs: 30_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const gitStatusDiff: EndpointToolDescriptor = {
    name: 'desktop.project.git_status_diff',
    title: 'Inspect git status and diff in an authorized local project',
    description:
      'Returns the current git branch, status summary, and bounded unified diff (unstaged or staged) for an authorized desktop project.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId'],
      properties: {
        projectId: projectIdSchema,
        staged: { type: 'boolean' },
        relativePath: relPathSchema,
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['isGitRepo', 'branch', 'status', 'diff', 'truncated'],
      properties: {
        isGitRepo: { type: 'boolean' },
        branch: { type: 'string', maxLength: 120 },
        headSha: { type: 'string', maxLength: 64 },
        status: { type: 'string', maxLength: 8192 },
        diff: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_OUTPUT_BYTES },
        truncated: { type: 'boolean' },
      },
    }),
    policyId: DESKTOP_PROJECT_READ_POLICY_ID,
    sensitivity: 'private',
    effect: 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-read'],
    timeoutMs: 30_000,
    maxConcurrency: 2,
    supportsCancellation: true,
    idempotent: true,
    resultKinds: ['json'],
  };

  const writeFile: EndpointToolDescriptor = {
    name: 'desktop.project.write',
    title: 'Write a text file in an authorized local project',
    description:
      'Creates or overwrites a UTF-8 file (up to 64 KiB) inside a desktop project authorized for code_edit or dev_exec. Requires expectedVersion (previous SHA-256) or null for creating a new file.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'relativePath', 'text', 'expectedVersion'],
      properties: {
        projectId: projectIdSchema,
        relativePath: relPathSchema,
        text: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_TEXT_BYTES },
        expectedVersion: { anyOf: [sha256Schema, { type: 'null' }] },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['version', 'bytes', 'diff'],
      properties: {
        version: sha256Schema,
        bytes: { type: 'integer', minimum: 0 },
        diff: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_OUTPUT_BYTES },
        gitBaselineSha: { type: 'string', maxLength: 64 },
      },
    }),
    policyId: DESKTOP_PROJECT_WRITE_POLICY_ID,
    sensitivity: 'private',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-write'],
    timeoutMs: 60_000,
    maxConcurrency: 1,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };

  const applyPatch: EndpointToolDescriptor = {
    name: 'desktop.project.apply_patch',
    title: 'Apply targeted text replacements in an authorized local project',
    description:
      'Applies one or more exact search/replace edits atomically to a file in a desktop project authorized for code_edit or dev_exec, returning the unified diff and new SHA-256 version.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'relativePath', 'edits'],
      properties: {
        projectId: projectIdSchema,
        relativePath: relPathSchema,
        expectedVersion: sha256Schema,
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['target', 'replacement'],
            properties: {
              target: { type: 'string', minLength: 1, maxLength: 16_384 },
              replacement: { type: 'string', maxLength: 16_384 },
            },
          },
        },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['version', 'bytes', 'appliedEdits', 'diff'],
      properties: {
        version: sha256Schema,
        bytes: { type: 'integer', minimum: 0 },
        appliedEdits: { type: 'integer', minimum: 1 },
        diff: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_OUTPUT_BYTES },
        gitBaselineSha: { type: 'string', maxLength: 64 },
      },
    }),
    policyId: DESKTOP_PROJECT_WRITE_POLICY_ID,
    sensitivity: 'private',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-write'],
    timeoutMs: 60_000,
    maxConcurrency: 1,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };

  const runCommand: EndpointToolDescriptor = {
    name: 'desktop.project.run_command',
    title: 'Run a scoped development command in an authorized local project',
    description:
      'Executes a structured argv command inside a desktop project authorized for dev_exec. Runs with shell=false, bounded output, and local edge guardrails (safe test/build/git commands auto-run; non-allowlisted commands require local desktop confirmation).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['projectId', 'argv'],
      properties: {
        projectId: projectIdSchema,
        argv: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: { type: 'string', maxLength: 1024 },
        },
        relativeCwd: relPathSchema,
        timeoutMs: { type: 'integer', minimum: 1_000, maximum: 120_000 },
        remoteApproval: {
          type: 'object',
          additionalProperties: false,
          required: ['approvalId', 'approved', 'argsHash', 'approvedAt', 'signature'],
          properties: {
            approvalId: projectIdSchema,
            approved: { type: 'boolean' },
            argsHash: sha256Schema,
            approvedAt: { type: 'integer', minimum: 0 },
            signature: sha256Schema,
          },
        },
      },
    },
    outputSchema: jsonOutputEnvelope({
      type: 'object',
      additionalProperties: false,
      required: ['exitCode', 'stdout', 'stderr', 'truncated', 'durationMs'],
      properties: {
        exitCode: { type: 'integer' },
        stdout: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_OUTPUT_BYTES },
        stderr: { type: 'string', maxLength: DESKTOP_PROJECT_MAX_OUTPUT_BYTES },
        truncated: { type: 'boolean' },
        durationMs: { type: 'integer', minimum: 0 },
      },
    }),
    policyId: DESKTOP_PROJECT_WRITE_POLICY_ID,
    sensitivity: 'private',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['project-exec'],
    timeoutMs: 120_000,
    maxConcurrency: 1,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };

  return [listMounts, listDir, readFile, grepProject, gitStatusDiff, writeFile, applyPatch, runCommand];
}
