import type { EndpointToolDescriptor } from './index.js';

export const SANDBOX_MAX_TEXT_BYTES = 262_144;
export const SANDBOX_MAX_COMMAND_TIMEOUT_MS = 14_400_000;
export const SANDBOX_MAX_CONCURRENCY = 32;

const relativePath = { type: 'string', minLength: 1, maxLength: 4096 } as const;
const versionHash = { type: 'string', pattern: '^[a-f0-9]{64}$' } as const;
const textBytes = { type: 'integer', minimum: 0, maximum: SANDBOX_MAX_TEXT_BYTES } as const;
const textContent = { type: 'string', maxLength: SANDBOX_MAX_TEXT_BYTES } as const;

export const SANDBOX_WORKSPACE_ACTIONS = ['list', 'read', 'write'] as const;
export type SandboxWorkspaceAction = (typeof SANDBOX_WORKSPACE_ACTIONS)[number];

function sandboxWorkspaceInputSchema(action: SandboxWorkspaceAction) {
  return {
    type: 'object',
    additionalProperties: false,
    required: action === 'list'
      ? []
      : action === 'write'
        ? ['relativePath', 'text']
        : ['relativePath'],
    properties: {
      relativePath: action === 'list' ? { type: 'string', maxLength: 4096 } : relativePath,
      ...(action === 'write'
        ? {
            text: textContent,
            expectedVersion: { anyOf: [versionHash, { type: 'null' }] },
          }
        : {}),
    },
  } as const;
}

function sandboxWorkspaceOutputSchema(action: SandboxWorkspaceAction) {
  return {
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
                error: { type: 'string', pattern: '^WORKSPACE_[A-Z_]+$', maxLength: 100 },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['ok', 'result'],
              properties: {
                ok: { const: true },
                result: action === 'list'
                  ? {
                      type: 'object',
                      additionalProperties: false,
                      required: ['entries', 'truncated'],
                      properties: {
                        entries: {
                          type: 'array',
                          maxItems: 500,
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
                    }
                  : {
                      type: 'object',
                      additionalProperties: false,
                      required: ['version', 'bytes', ...(action === 'read' ? ['text'] : [])],
                      properties: {
                        version: versionHash,
                        bytes: textBytes,
                        ...(action === 'read' ? { text: textContent } : {}),
                      },
                    },
              },
            },
          ],
        },
      },
    },
  } as const;
}

export function sandboxWorkspaceDescriptor(action: SandboxWorkspaceAction): EndpointToolDescriptor {
  const isWrite = action === 'write';
  return {
    name: `sandbox.workspace.${action}`,
    title: `${action} files in the isolated cloud sandbox workspace`,
    description: 'Operates inside the hardware-isolated cloud sandbox workspace. Relative paths stay within the sandbox workspace root. No host secrets or personal device directories are mounted.',
    inputSchema: sandboxWorkspaceInputSchema(action),
    outputSchema: sandboxWorkspaceOutputSchema(action),
    policyId: 'sandbox.isolated-compute',
    sensitivity: 'public',
    effect: isWrite ? 'write' : 'read',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: [isWrite ? 'sandbox-workspace-write' : 'sandbox-workspace-read'],
    timeoutMs: 60_000,
    maxConcurrency: 16,
    supportsCancellation: true,
    idempotent: !isWrite,
    resultKinds: ['json'],
  };
}

export const SANDBOX_COMMAND_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['cmd'],
  properties: {
    cmd: { type: 'string', minLength: 1, maxLength: 32_768 },
    cwd: { type: 'string', maxLength: 4096 },
    timeoutMs: { type: 'integer', minimum: 1_000, maximum: SANDBOX_MAX_COMMAND_TIMEOUT_MS },
  },
} as const;

export const SANDBOX_COMMAND_OUTPUT_SCHEMA = {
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
        type: 'object',
        additionalProperties: false,
        required: ['exitCode', 'stdout', 'stderr', 'truncated', 'timedOut', 'durationMs'],
        properties: {
          exitCode: { type: ['integer', 'null'] },
          stdout: { type: 'string', maxLength: SANDBOX_MAX_TEXT_BYTES },
          stderr: { type: 'string', maxLength: SANDBOX_MAX_TEXT_BYTES },
          truncated: { type: 'boolean' },
          timedOut: { type: 'boolean' },
          durationMs: { type: 'integer', minimum: 0 },
        },
      },
    },
  },
} as const;

export function sandboxCommandDescriptor(): EndpointToolDescriptor {
  return {
    name: 'sandbox.command.run',
    title: 'Run a shell command in the isolated cloud sandbox',
    description: 'Executes a POSIX shell command inside the hardware-isolated cloud sandbox MicroVM with zero raw user secrets. Outbound API credentials, when authorized, are mediated by the Brain proxy.',
    inputSchema: SANDBOX_COMMAND_INPUT_SCHEMA,
    outputSchema: SANDBOX_COMMAND_OUTPUT_SCHEMA,
    policyId: 'sandbox.isolated-compute',
    sensitivity: 'public',
    effect: 'write',
    confirmation: 'never',
    requiresForeground: false,
    requiredPermissions: ['sandbox-command'],
    timeoutMs: SANDBOX_MAX_COMMAND_TIMEOUT_MS,
    maxConcurrency: 8,
    supportsCancellation: true,
    idempotent: false,
    resultKinds: ['json'],
  };
}
