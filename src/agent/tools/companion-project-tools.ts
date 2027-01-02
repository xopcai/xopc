import { createHash, randomUUID } from 'node:crypto';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import {
  EndpointToolExecutionError,
  type EndpointToolRuntime,
} from '../../endpoint-tools/index.js';
import { matchingWorkspaces, resolveExecutionTarget } from '../../endpoint-tools/execution-router.js';
import { consumeClarificationApproval } from '../../storage/sqlite/clarification-wait-repository.js';
import { getEmbeddedExecutionRunId } from '../embedded/execution-context.js';
import type { GatewayClarifyRequestFn } from './clarify-tool.js';

export interface CompanionProjectToolsDeps {
  runtime: EndpointToolRuntime;
  getConversationId: () => string;
  requestClarification?: GatewayClarifyRequestFn;
}

export const COMPANION_DEVICES_SETTINGS_LINK = 'xopc://open?kind=settings&id=capabilities%2Fdevices';
export const SYSTEM_FULL_DISK_SETTINGS_LINK = 'xopc://open?kind=settings&id=system%3AfullDisk';
export const SYSTEM_STORAGE_SETTINGS_LINK = 'xopc://open?kind=settings&id=system%3Astorage';

export interface CompanionProjectToolDetails {
  executionTarget: 'local_companion';
  deviceId?: string;
  deviceName?: string;
  endpointId?: string;
  jobId?: string;
  projectId?: string;
  projectLabel?: string;
  authorizedProjectCount?: number;
  needsFolderAuth?: boolean;
  permissionDenied?: boolean;
  settingsLink?: string;
  fallbackHint?: string;
  offlineReason?: 'offline' | 'paused' | 'screen_locked';
  suggestedActions?: Array<'resume_companion' | 'fallback_cloud_sandbox' | 'retry'>;
}

interface MountedProjectRef {
  id: string;
  label: string;
  tier: 'read_only' | 'code_edit' | 'dev_exec';
  gitBranch?: string;
  summary?: string;
}

function extractJsonValue(result: { content: Array<{ type: string; value?: unknown; text?: string }> }): Record<string, unknown> | undefined {
  const first = result.content[0];
  if (!first) return undefined;
  if (first.type === 'json' && first.value && typeof first.value === 'object') {
    return first.value as Record<string, unknown>;
  }
  return undefined;
}

const offlineHint = 'Wait for the selected desktop to reconnect. Use Cloud Sandbox only for portable tasks.';

function resolveOnlineDesktopEndpoint(
  runtime: EndpointToolRuntime,
  conversationId: string,
  preferredDevice?: string,
  preferredWorkspace?: string,
  requiredTool = 'desktop.project.list_mounts',
):
  | { ok: true; endpointId: string; displayName: string; principalId: string; deviceId: string; workspaceId?: string }
  | {
      ok: false;
      code: string;
      offlineReason?: 'offline' | 'paused' | 'screen_locked';
      deviceId?: string;
      deviceName?: string;
      suggestedActions: Array<'resume_companion' | 'fallback_cloud_sandbox' | 'retry'>;
      message: string;
      fallbackHint: string;
      candidates?: Array<{ deviceId: string; endpointId?: string; displayName: string; workspaceId?: string; workspaceLabel?: string }>;
    } {
  const routed = resolveExecutionTarget(runtime, {
    conversationId,
    explicitDevice: preferredDevice,
    explicitWorkspace: preferredWorkspace,
    requiredTool,
    portable: false,
  });
  if (routed.ok) {
    return {
      ok: true,
      endpointId: routed.endpointId,
      workspaceId: routed.workspaceId,
      displayName: routed.device.displayName,
      principalId: routed.device.principalId ?? routed.device.deviceId,
      deviceId: routed.device.deviceId,
    };
  }
  if (routed.code === 'AMBIGUOUS_TARGET') {
    return {
      ok: false,
      code: 'AMBIGUOUS_TARGET',
      message: routed.message,
      fallbackHint: 'Ask the user to pick a specific computer or workspace in the chat execution environment selector.',
      suggestedActions: ['retry'],
      candidates: routed.candidates,
    };
  }
  if (routed.code === 'DEVICE_PAUSED') {
    return {
      ok: false,
      code: 'COMPANION_PAUSED',
      offlineReason: 'paused',
      deviceId: routed.device?.deviceId,
      deviceName: routed.device?.displayName,
      suggestedActions: ['resume_companion', 'fallback_cloud_sandbox'],
      message: routed.message,
      fallbackHint: 'Resume the Companion bridge from desktop/mobile or fall back to Cloud Sandbox for portable tasks.',
    };
  }
  if (routed.code === 'DEVICE_SCREEN_LOCKED') {
    return {
      ok: false,
      code: 'COMPANION_SCREEN_LOCKED',
      offlineReason: 'screen_locked',
      deviceId: routed.device?.deviceId,
      deviceName: routed.device?.displayName,
      suggestedActions: ['fallback_cloud_sandbox', 'retry'],
      message: routed.message,
      fallbackHint: 'Enable "Unattended mode while locked" on your desktop to allow remote project access when away, or use Cloud Sandbox for portable work.',
    };
  }
  if (routed.code === 'CAPABILITY_UNSUPPORTED') {
    return { ok: false, code: routed.code, message: routed.message, suggestedActions: ['retry'],
      fallbackHint: 'Check the selected desktop’s capabilities and permissions.' };
  }
  return {
    ok: false,
    code: routed.code === 'DEVICE_STANDBY' ? 'COMPANION_STANDBY' : 'COMPANION_OFFLINE',
    offlineReason: 'offline',
    deviceId: routed.device?.deviceId,
    deviceName: routed.device?.displayName,
    suggestedActions: ['retry', 'fallback_cloud_sandbox'],
    message: routed.message,
    fallbackHint: offlineHint,
  };
}

async function invokeDesktopTool(
  runtime: EndpointToolRuntime,
  endpointId: string,
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const activeTool = runtime.registry.getTool(endpointId, toolName);
  const descriptorRevision = activeTool?.revision ?? 'unknown';
  const result = await runtime.invocations.invoke({
    endpointId,
    toolCallId,
    toolName,
    arguments: args,
    descriptorRevision,
    signal,
  });
  return extractJsonValue(result) ?? { ok: false, error: 'INVALID_DESKTOP_RESPONSE' };
}

async function fetchMountedProjects(
  runtime: EndpointToolRuntime,
  endpointId: string,
  toolCallId: string,
  signal?: AbortSignal,
): Promise<MountedProjectRef[]> {
  const payload = await invokeDesktopTool(runtime, endpointId, `${toolCallId}:mounts`, 'desktop.project.list_mounts', {}, signal);
  if (payload.ok !== true || !payload.result || typeof payload.result !== 'object') return [];
  const raw = (payload.result as { projects?: unknown }).projects;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is MountedProjectRef => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'));
}

export async function resolveProjectOnDesktop(
  runtime: EndpointToolRuntime,
  conversationId: string,
  projectRef: string,
  toolCallId: string,
  preferredDevice?: string,
  signal?: AbortSignal,
  requiredTool?: string,
): Promise<
  | { ok: true; endpointId: string; principalId: string; deviceName: string; project: MountedProjectRef }
  | {
      ok: false;
      error: string;
      message: string;
      settingsLink?: string;
      fallbackHint?: string;
      offlineReason?: 'offline' | 'paused' | 'screen_locked';
      deviceId?: string;
      deviceName?: string;
      suggestedActions?: Array<'resume_companion' | 'fallback_cloud_sandbox' | 'retry'>;
      candidates?: Array<{ deviceId: string; endpointId?: string; displayName: string; workspaceId?: string; workspaceLabel?: string }>;
    }
> {
  const desktop = resolveOnlineDesktopEndpoint(runtime, conversationId, preferredDevice, projectRef, requiredTool);
  if (!desktop.ok) {
    return {
      ok: false,
      error: desktop.code,
      message: desktop.message,
      fallbackHint: desktop.fallbackHint,
      ...(desktop.offlineReason ? { offlineReason: desktop.offlineReason } : {}),
      ...(desktop.deviceId ? { deviceId: desktop.deviceId } : {}),
      ...(desktop.deviceName ? { deviceName: desktop.deviceName } : {}),
      suggestedActions: desktop.suggestedActions,
      ...(desktop.candidates ? { candidates: desktop.candidates } : {}),
    };
  }

  const trimmed = projectRef.trim();
  const mounts = await fetchMountedProjects(runtime, desktop.endpointId, toolCallId, signal);
  const matches = desktop.workspaceId
    ? mounts.filter(m => m.id === desktop.workspaceId)
    : matchingWorkspaces(mounts, trimmed, m => m.id);
  if (matches.length > 1) {
    return { ok: false, error: 'AMBIGUOUS_TARGET', message: 'Choose a specific workspace ID.',
      candidates: matches.map(m => ({ deviceId: desktop.deviceId, displayName: desktop.displayName,
        workspaceId: m.id, workspaceLabel: m.label })) };
  }
  const chosen = matches[0];
  if (chosen && desktop.workspaceId && !matchingWorkspaces([chosen], trimmed, m => m.id).length) {
    return { ok: false, error: 'WORKSPACE_MISMATCH', message: 'Requested project conflicts with the selected workspace.' };
  }
  if (!chosen) {
    const available = mounts.map((m) => `${m.label} (${m.tier})`).join(', ') || 'none';
    return {
      ok: false,
      error: 'PROJECT_NOT_FOUND',
      message: `No authorized local project matched "${trimmed}" on "${desktop.displayName}". Available projects: ${available}.`,
      settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
      fallbackHint: `Guide the user to authorize this local folder via ${COMPANION_DEVICES_SETTINGS_LINK}.`,
    };
  }
  return { ok: true, endpointId: desktop.endpointId, principalId: desktop.principalId, deviceName: desktop.displayName, project: chosen };
}

export function projectRouteFailure(
  failure: Extract<Awaited<ReturnType<typeof resolveProjectOnDesktop>>, { ok: false }>,
): AgentToolResult<CompanionProjectToolDetails> {
  return formatToolResult(failure, {
    executionTarget: 'local_companion',
    fallbackHint: failure.fallbackHint,
    offlineReason: failure.offlineReason,
    deviceId: failure.deviceId,
    deviceName: failure.deviceName,
    suggestedActions: failure.suggestedActions,
    ...(failure.error === 'PROJECT_NOT_FOUND' ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK } : {}),
  });
}

const COMPANION_AUTH_GUIDANCE_ERRORS = new Set([
  'PROJECT_WRITE_FORBIDDEN',
  'PROJECT_EXEC_FORBIDDEN',
  'PROJECT_PATH_DENIED',
  'PROJECT_CODING_FORBIDDEN',
  'PROJECT_CODING_DISABLED',
]);

function formatToolResult(
  payload: Record<string, unknown>,
  details: CompanionProjectToolDetails,
): AgentToolResult<CompanionProjectToolDetails> {
  const errorCode = payload.ok === false && typeof payload.error === 'string' ? payload.error : '';
  const needsAuthUpgrade = COMPANION_AUTH_GUIDANCE_ERRORS.has(errorCode);
  const enrichedPayload = needsAuthUpgrade && !payload.settingsLink
    ? {
        ...payload,
        settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
        fallbackHint: `Guide the user to update folder permissions in Companion settings via ${COMPANION_DEVICES_SETTINGS_LINK}.`,
      }
    : payload;
  const enrichedDetails = needsAuthUpgrade
    ? {
        ...details,
        needsFolderAuth: true,
        settingsLink: details.settingsLink ?? COMPANION_DEVICES_SETTINGS_LINK,
      }
    : details;
  return {
    content: [{ type: 'text', text: JSON.stringify(enrichedPayload) }],
    details: enrichedDetails,
  };
}

const ListSchema = Type.Object({
  project: Type.Optional(Type.String({ description: 'Mounted local project label or UUID. Omit to list all authorized local projects.' })),
  relativePath: Type.Optional(Type.String({ description: 'Optional relative subdirectory inside the project.' })),
  device: Type.Optional(Type.String({ description: 'Optional target desktop name if multiple computers are online.' })),
});

const ReadSchema = Type.Object({
  project: Type.String({ minLength: 1, description: 'Mounted local project label or UUID.' }),
  relativePath: Type.String({ minLength: 1, description: 'Relative file path inside the mounted project.' }),
  startLine: Type.Optional(Type.Integer({ minimum: 1 })),
  endLine: Type.Optional(Type.Integer({ minimum: 1 })),
  device: Type.Optional(Type.String()),
});

const GrepSchema = Type.Object({
  project: Type.String({ minLength: 1, description: 'Mounted local project label or UUID.' }),
  query: Type.String({ minLength: 1, description: 'Search pattern or substring.' }),
  relativePath: Type.Optional(Type.String({ description: 'Optional subdirectory or file to scope search.' })),
  regex: Type.Optional(Type.Boolean()),
  caseSensitive: Type.Optional(Type.Boolean()),
  maxMatches: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  device: Type.Optional(Type.String()),
});

const GitSchema = Type.Object({
  project: Type.String({ minLength: 1, description: 'Mounted local project label or UUID.' }),
  relativePath: Type.Optional(Type.String({ description: 'Optional path filter for git status/diff.' })),
  staged: Type.Optional(Type.Boolean({ description: 'Show staged diff (--cached).' })),
  device: Type.Optional(Type.String()),
});

const EditSchema = Type.Object({
  project: Type.String({ minLength: 1, description: 'Mounted local project label or UUID (requires code_edit or dev_exec tier).' }),
  relativePath: Type.String({ minLength: 1, description: 'Relative file path inside the mounted project.' }),
  mode: Type.Union([Type.Literal('patch'), Type.Literal('write')], {
    description: 'Use "patch" for targeted edits on an existing file, or "write" to create/replace a full file.',
  }),
  expectedVersion: Type.Union([Type.String(), Type.Null()], {
    description: 'SHA-256 version returned by companion_project_read, or null when creating a brand-new file in write mode.',
  }),
  edits: Type.Optional(
    Type.Array(
      Type.Object({
        target: Type.String({ minLength: 1 }),
        replacement: Type.String(),
      }),
      { minItems: 1, maxItems: 20 },
    ),
  ),
  text: Type.Optional(Type.String({ description: 'Full UTF-8 content when mode is "write".' })),
  device: Type.Optional(Type.String()),
});

const ExecSchema = Type.Object({
  project: Type.String({ minLength: 1, description: 'Mounted local project label or UUID (requires dev_exec tier).' }),
  argv: Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 64, description: 'Executable and arguments array (no shell interpolation), e.g. ["pnpm", "test"].' }),
  relativeCwd: Type.Optional(Type.String({ description: 'Optional relative working directory inside the project.' })),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1_000, maximum: 120_000 })),
  device: Type.Optional(Type.String()),
});

function computeCommandApprovalHash(projectId: string, argv: string[], relativeCwd?: string): string {
  return createHash('sha256')
    .update(JSON.stringify([projectId, argv, relativeCwd ?? '']))
    .digest('hex');
}

/**
 * First-class Hybrid Companion project tools allowing Cloud Ada to inspect, edit, and run commands
 * inside the user's authorized local desktop repositories with automatic device resolution,
 * structured offline fallback hints, and mobile-capable remote command approval.
 */
export function createCompanionProjectTools(deps: CompanionProjectToolsDeps): AgentTool[] {
  const wrapExecution = async (
    fn: () => Promise<AgentToolResult<CompanionProjectToolDetails>>,
  ): Promise<AgentToolResult<CompanionProjectToolDetails>> => {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof EndpointToolExecutionError && (error.code === 'ENDPOINT_OFFLINE' || error.code === 'PERMISSION_DENIED')) {
        if (error.code === 'PERMISSION_DENIED') {
          return formatToolResult(
            {
              ok: false,
              error: 'COMPANION_PERMISSION_DENIED',
              message: error.message || 'Local Companion denied access to this folder or operation.',
              settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
              systemPermissionsLink: SYSTEM_FULL_DISK_SETTINGS_LINK,
              fallbackHint: `Guide the user to adjust folder permissions at ${COMPANION_DEVICES_SETTINGS_LINK} or grant macOS Full Disk Access via ${SYSTEM_FULL_DISK_SETTINGS_LINK}.`,
            },
            {
              executionTarget: 'local_companion',
              needsFolderAuth: true,
              permissionDenied: true,
              settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
              fallbackHint: `Guide the user to adjust folder permissions at ${COMPANION_DEVICES_SETTINGS_LINK} or grant macOS Full Disk Access via ${SYSTEM_FULL_DISK_SETTINGS_LINK}.`,
            },
          );
        }
        return formatToolResult(
          { ok: false, error: 'COMPANION_OFFLINE', message: error.message, fallbackHint: offlineHint },
          { executionTarget: 'local_companion', fallbackHint: offlineHint, offlineReason: 'offline',
            suggestedActions: ['retry', 'fallback_cloud_sandbox'] },
        );
      }
      throw error;
    }
  };

  const listTool: AgentTool = {
    name: 'companion_project_list',
    label: 'List Local Companion Projects / Files',
    description:
      'List authorized local project folders on the user\'s connected desktop/Mac (when `project` is omitted) or list files inside a specific local project.',
    parameters: ListSchema,
    async execute(toolCallId, raw, signal) {
      return wrapExecution(async () => {
        const params = raw as Static<typeof ListSchema>;
        if (!params.project?.trim()) {
          const desktop = resolveOnlineDesktopEndpoint(deps.runtime, deps.getConversationId(), params.device);
          if (!desktop.ok) {
            return formatToolResult(
              {
                ok: false,
                error: desktop.code,
                message: desktop.message,
                fallbackHint: desktop.fallbackHint,
                ...(desktop.candidates ? { candidates: desktop.candidates } : {}),
              },
              {
                executionTarget: 'local_companion',
                fallbackHint: desktop.fallbackHint,
                ...(desktop.offlineReason ? { offlineReason: desktop.offlineReason } : {}),
                ...(desktop.deviceId ? { deviceId: desktop.deviceId } : {}),
                ...(desktop.deviceName ? { deviceName: desktop.deviceName } : {}),
                suggestedActions: desktop.suggestedActions,
              },
            );
          }
          const projects = await fetchMountedProjects(deps.runtime, desktop.endpointId, toolCallId, signal);
          const empty = projects.length === 0;
          return formatToolResult(
            {
              ok: true,
              deviceName: desktop.displayName,
              projects,
              ...(empty
                ? {
                    settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
                    systemPermissionsLink: SYSTEM_FULL_DISK_SETTINGS_LINK,
                    systemStorageLink: SYSTEM_STORAGE_SETTINGS_LINK,
                    hint: `No local folders are authorized on "${desktop.displayName}" yet. Guide the user with a clickable link to authorize folders (${COMPANION_DEVICES_SETTINGS_LINK}), or open macOS Storage (${SYSTEM_STORAGE_SETTINGS_LINK}) / Full Disk Access (${SYSTEM_FULL_DISK_SETTINGS_LINK}) directly when relevant.`,
                  }
                : {}),
            },
            {
              executionTarget: 'local_companion',
              deviceName: desktop.displayName,
              endpointId: desktop.endpointId,
              authorizedProjectCount: projects.length,
              ...(empty ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK } : {}),
            },
          );
        }

        const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(), params.project, toolCallId, params.device, signal);
        if (!resolved.ok) return projectRouteFailure(resolved);
        const payload = await invokeDesktopTool(
          deps.runtime,
          resolved.endpointId,
          toolCallId,
          'desktop.project.list',
          {
            projectId: resolved.project.id,
            ...(params.relativePath ? { relativePath: params.relativePath } : {}),
          },
          signal,
        );
        return formatToolResult(payload, {
          executionTarget: 'local_companion',
          deviceName: resolved.deviceName,
          endpointId: resolved.endpointId,
          projectId: resolved.project.id,
          projectLabel: resolved.project.label,
        });
      });
    },
  };

  const readTool: AgentTool = {
    name: 'companion_project_read',
    label: 'Read Local Companion File',
    description:
      'Read a UTF-8 source file from an authorized local project on the user\'s connected desktop/Mac. Returns content, totalLines, and SHA-256 version for safe editing.',
    parameters: ReadSchema,
    async execute(toolCallId, raw, signal) {
      return wrapExecution(async () => {
        const params = raw as Static<typeof ReadSchema>;
        const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(), params.project, toolCallId, params.device, signal);
        if (!resolved.ok) return projectRouteFailure(resolved);
        const payload = await invokeDesktopTool(
          deps.runtime,
          resolved.endpointId,
          toolCallId,
          'desktop.project.read',
          {
            projectId: resolved.project.id,
            relativePath: params.relativePath,
            ...(params.startLine !== undefined ? { startLine: params.startLine } : {}),
            ...(params.endLine !== undefined ? { endLine: params.endLine } : {}),
          },
          signal,
        );
        return formatToolResult(payload, {
          executionTarget: 'local_companion',
          deviceName: resolved.deviceName,
          endpointId: resolved.endpointId,
          projectId: resolved.project.id,
          projectLabel: resolved.project.label,
        });
      });
    },
  };

  const grepTool: AgentTool = {
    name: 'companion_project_grep',
    label: 'Search Local Companion Project',
    description: 'Search text or regex matches across files inside an authorized local project on the user\'s connected desktop/Mac.',
    parameters: GrepSchema,
    async execute(toolCallId, raw, signal) {
      return wrapExecution(async () => {
        const params = raw as Static<typeof GrepSchema>;
        const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(), params.project, toolCallId, params.device, signal);
        if (!resolved.ok) return projectRouteFailure(resolved);
        const payload = await invokeDesktopTool(
          deps.runtime,
          resolved.endpointId,
          toolCallId,
          'desktop.project.grep',
          {
            projectId: resolved.project.id,
            query: params.query,
            ...(params.relativePath ? { relativePath: params.relativePath } : {}),
            ...(params.regex !== undefined ? { regex: params.regex } : {}),
            ...(params.caseSensitive !== undefined ? { caseSensitive: params.caseSensitive } : {}),
            ...(params.maxMatches !== undefined ? { maxMatches: params.maxMatches } : {}),
          },
          signal,
        );
        return formatToolResult(payload, {
          executionTarget: 'local_companion',
          deviceName: resolved.deviceName,
          endpointId: resolved.endpointId,
          projectId: resolved.project.id,
          projectLabel: resolved.project.label,
        });
      });
    },
  };

  const gitTool: AgentTool = {
    name: 'companion_project_git',
    label: 'Inspect Local Companion Git Status & Diff',
    description: 'Read current git branch, HEAD SHA, status, and diff inside an authorized local project on the user\'s connected desktop/Mac.',
    parameters: GitSchema,
    async execute(toolCallId, raw, signal) {
      return wrapExecution(async () => {
        const params = raw as Static<typeof GitSchema>;
        const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(), params.project, toolCallId, params.device, signal);
        if (!resolved.ok) return projectRouteFailure(resolved);
        const payload = await invokeDesktopTool(
          deps.runtime,
          resolved.endpointId,
          toolCallId,
          'desktop.project.git_status_diff',
          {
            projectId: resolved.project.id,
            ...(params.relativePath ? { relativePath: params.relativePath } : {}),
            ...(params.staged !== undefined ? { staged: params.staged } : {}),
          },
          signal,
        );
        return formatToolResult(payload, {
          executionTarget: 'local_companion',
          deviceName: resolved.deviceName,
          endpointId: resolved.endpointId,
          projectId: resolved.project.id,
          projectLabel: resolved.project.label,
        });
      });
    },
  };

  const editTool: AgentTool = {
    name: 'companion_project_edit',
    label: 'Edit Local Companion File',
    description:
      'Apply targeted patches or write a file inside an authorized local project on the user\'s connected desktop/Mac (requires code_edit or dev_exec tier). Always pass expectedVersion from companion_project_read (or null for a brand-new file).',
    parameters: EditSchema,
    async execute(toolCallId, raw, signal) {
      return wrapExecution(async () => {
        const params = raw as Static<typeof EditSchema>;
        const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(), params.project, toolCallId, params.device, signal);
        if (!resolved.ok) return projectRouteFailure(resolved);
        const isPatch = params.mode === 'patch';
        const payload = await invokeDesktopTool(
          deps.runtime,
          resolved.endpointId,
          toolCallId,
          isPatch ? 'desktop.project.apply_patch' : 'desktop.project.write',
          isPatch
            ? {
                projectId: resolved.project.id,
                relativePath: params.relativePath,
                expectedVersion: params.expectedVersion ?? '',
                edits: params.edits ?? [],
              }
            : {
                projectId: resolved.project.id,
                relativePath: params.relativePath,
                expectedVersion: params.expectedVersion,
                text: params.text ?? '',
              },
          signal,
        );
        return formatToolResult(payload, {
          executionTarget: 'local_companion',
          deviceName: resolved.deviceName,
          endpointId: resolved.endpointId,
          projectId: resolved.project.id,
          projectLabel: resolved.project.label,
        });
      });
    },
  };

  const execTool: AgentTool = {
    name: 'companion_project_exec',
    label: 'Run Command on Local Companion',
    description:
      'Run a dev/test/lint/build command inside an authorized local project on the user\'s connected desktop/Mac (requires dev_exec tier). Safe read/test/lint commands run automatically; sensitive commands request user approval on mobile/web.',
    parameters: ExecSchema,
    async execute(toolCallId, raw, signal) {
      return wrapExecution(async () => {
        const params = raw as Static<typeof ExecSchema>;
        const resolved = await resolveProjectOnDesktop(deps.runtime, deps.getConversationId(), params.project, toolCallId, params.device, signal);
        if (!resolved.ok) return projectRouteFailure(resolved);

        const baseArgs: Record<string, unknown> = {
          projectId: resolved.project.id,
          argv: params.argv,
          ...(params.relativeCwd ? { relativeCwd: params.relativeCwd } : {}),
          ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        };

        const conversationId = deps.getConversationId();
        const approvalHash = computeCommandApprovalHash(resolved.project.id, params.argv, params.relativeCwd);
        const approvalKey = createHash('sha256')
          .update(JSON.stringify(['companion.project.exec', resolved.principalId, approvalHash]))
          .digest('hex');
        const resumedDecision = consumeClarificationApproval(conversationId, approvalKey);
        const waiting = resumedDecision && deps.runtime.jobs?.list({ conversationId, status: 'awaiting_approval' })
          .find(j => j.kind === 'command' && j.pendingApproval?.approvalId === approvalKey);
        const commandJob = waiting || deps.runtime.jobs?.create({
          kind: 'command', conversationId, runId: getEmbeddedExecutionRunId(), deviceId: resolved.principalId,
          deviceName: resolved.deviceName, endpointId: resolved.endpointId, workspaceId: resolved.project.id,
          workspaceLabel: resolved.project.label, title: 'Local command · ' + params.argv[0], initialStatus: 'running',
        });
        if (waiting) deps.runtime.jobs.resolveApproval(waiting.jobId, approvalKey, resumedDecision!);
        try {
          const signAndRunApproved = async (suffix: string) => {
            const approvalId = randomUUID();
            const approvedAt = Date.now();
            const signature = deps.runtime.registry.signRemoteApproval(resolved.endpointId, {
              approvalId,
              argsHash: approvalHash,
              approvedAt,
            });
            if (!signature) {
              return {
                ok: false,
                error: 'COMPANION_OFFLINE',
                message: 'Desktop connection dropped before remote approval could be signed.',
              } as Record<string, unknown>;
            }
            return invokeDesktopTool(
              deps.runtime,
              resolved.endpointId,
              `${toolCallId}:${suffix}`,
              'desktop.project.run_command',
              {
                ...baseArgs,
                remoteApproval: {
                  approvalId,
                  approved: true,
                  argsHash: approvalHash,
                  approvedAt,
                  signature,
                },
              },
              signal,
            );
          };

          // Check if this resumed turn already carries a persisted approval decision from mobile/web
          if (resumedDecision === 'denied') {
            if (commandJob) deps.runtime.jobs.transition(commandJob.jobId, 'failed', { error: 'PROJECT_COMMAND_DENIED' });
            return formatToolResult(
              { ok: false, error: 'PROJECT_COMMAND_DENIED', message: 'Command execution was denied by the user.' },
              {
                executionTarget: 'local_companion',
                deviceName: resolved.deviceName,
                endpointId: resolved.endpointId,
                projectId: resolved.project.id,
                projectLabel: resolved.project.label,
              },
            );
          }

          let payload = resumedDecision === 'approved'
            ? await signAndRunApproved('resumed-approved')
            : await invokeDesktopTool(
                deps.runtime,
                resolved.endpointId,
                toolCallId,
                'desktop.project.run_command',
                baseArgs,
                signal,
              );

          // Bridge unattended remote approval back to the user's active mobile/web chat as a native Approval Card
          if (
            payload.ok === false
            && (payload.error === 'PROJECT_REMOTE_APPROVAL_REQUIRED' || payload.error === 'PROJECT_COMMAND_CONFIRMATION_REQUIRED')
            && deps.requestClarification
          ) {
            const runId = getEmbeddedExecutionRunId();
            if (runId) {
              const cmdPreview = params.argv.join(' ').slice(0, 200);
              const reason = typeof payload.message === 'string' && payload.message.trim()
                ? payload.message.trim()
                : 'Command is outside the auto-run allowlist.';
              const clarification = await deps.requestClarification(
                { conversationId, runId, toolCallId },
                {
                  kind: 'approval',
                  approvalKey,
                  question: `Allow running \`${cmdPreview}\` on ${resolved.deviceName} (${resolved.project.label})?`,
                  approval: {
                    operation: 'Run local command',
                    target: `${resolved.deviceName} · ${resolved.project.label}`,
                    impact: `${cmdPreview} — ${reason}`.slice(0, 500),
                    riskTier: 'tier2',
                    allowedDecisions: ['approve', 'deny'],
                  },
                },
              );
              if (clarification.status === 'waiting') {
                if (commandJob) deps.runtime.jobs.requestApproval(commandJob.jobId, {
                  approvalId: approvalKey, deviceId: resolved.principalId, workspaceId: resolved.project.id,
                  action: 'project_exec', argsHash: approvalHash, summary: cmdPreview, decision: 'pending', requestedAt: Date.now(),
                });
                return formatToolResult(
                  {
                    ok: false,
                    error: 'APPROVAL_WAITING',
                    message: `Waiting for user approval on mobile/web before running "${cmdPreview}" on ${resolved.deviceName}. End this turn now; once approved, re-invoke companion_project_exec with the same arguments.`,
                  },
                  {
                    executionTarget: 'local_companion',
                    deviceName: resolved.deviceName,
                    endpointId: resolved.endpointId,
                    projectId: resolved.project.id,
                    projectLabel: resolved.project.label,
                  },
                );
              }
              const approved = clarification.status === 'answered'
                && (clarification.answer === 'approve'
                  || clarification.answer === 'approve_once'
                  || clarification.answer === 'approve_session'
                  || clarification.answer === 'allow');
              if (!approved) {
                if (commandJob) deps.runtime.jobs.transition(commandJob.jobId, 'failed', { error: 'PROJECT_COMMAND_DENIED' });
                return formatToolResult(
                  { ok: false, error: 'PROJECT_COMMAND_DENIED', message: 'Command execution was denied by the user.' },
                  {
                    executionTarget: 'local_companion',
                    deviceName: resolved.deviceName,
                    endpointId: resolved.endpointId,
                    projectId: resolved.project.id,
                    projectLabel: resolved.project.label,
                  },
                );
              }
              payload = await signAndRunApproved('approved');
            }
          }

          const code = (payload.result as { exitCode?: number } | undefined)?.exitCode;
          if (typeof code === 'number' && code !== 0) payload = { ...payload, ok: false, error: 'COMMAND_EXIT_' + code };
          if (commandJob) {
            deps.runtime.jobs.transition(commandJob.jobId, payload.ok === true && code === 0 ? 'succeeded' : 'failed',
              payload.ok === true ? undefined : { error: String(payload.error ?? 'COMMAND_FAILED') });
          }
          return formatToolResult(payload, {
            executionTarget: 'local_companion',
            deviceName: resolved.deviceName,
            endpointId: resolved.endpointId,
            projectId: resolved.project.id,
            projectLabel: resolved.project.label,
            jobId: commandJob?.jobId,
          });
        } finally {
          if (commandJob && deps.runtime.jobs.get(commandJob.jobId)?.status === 'running') {
            deps.runtime.jobs.transition(commandJob.jobId, 'unknown');
          }
        }
      });
    },
  };

  return [listTool, readTool, grepTool, gitTool, editTool, execTool];
}
