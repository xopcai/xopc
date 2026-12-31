import { createHash, randomUUID } from 'node:crypto';

import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import {
  EndpointToolExecutionError,
  endpointToolRevision,
  type EndpointToolRuntime,
} from '../../endpoint-tools/index.js';
import { resolveHybridCompanionViews } from '../../endpoint-tools/hybrid-companion-context.js';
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

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function extractJsonValue(result: { content: Array<{ type: string; value?: unknown; text?: string }> }): Record<string, unknown> | undefined {
  const first = result.content[0];
  if (!first) return undefined;
  if (first.type === 'json' && first.value && typeof first.value === 'object') {
    return first.value as Record<string, unknown>;
  }
  return undefined;
}

function buildOfflineGuidance(runtime: EndpointToolRuntime): {
  code: 'COMPANION_OFFLINE' | 'COMPANION_PAUSED' | 'COMPANION_SCREEN_LOCKED';
  offlineReason: 'offline' | 'paused' | 'screen_locked';
  deviceId?: string;
  deviceName?: string;
  suggestedActions: Array<'resume_companion' | 'fallback_cloud_sandbox' | 'retry'>;
  message: string;
  fallbackHint: string;
} {
  const views = resolveHybridCompanionViews(runtime);
  const paused = views.find((v) => v.paused);
  if (paused) {
    return {
      code: 'COMPANION_PAUSED',
      offlineReason: 'paused',
      deviceId: paused.deviceId,
      deviceName: paused.displayName,
      suggestedActions: ['resume_companion', 'fallback_cloud_sandbox'],
      message: `Local Companion "${paused.displayName}" is currently paused (Kill Switch enabled).`,
      fallbackHint: 'Resume the Companion bridge from desktop/mobile or fall back to Cloud Sandbox for portable tasks.',
    };
  }
  const locked = views.find((v) => v.screenLocked && v.unattendedMode === 'locked_block');
  if (locked) {
    return {
      code: 'COMPANION_SCREEN_LOCKED',
      offlineReason: 'screen_locked',
      deviceId: locked.deviceId,
      deviceName: locked.displayName,
      suggestedActions: ['fallback_cloud_sandbox', 'retry'],
      message: `Local Companion "${locked.displayName}" is screen-locked and unattended project access is disabled.`,
      fallbackHint: 'Enable "Unattended mode while locked" on your desktop to allow remote project access when away, or use Cloud Sandbox for portable work.',
    };
  }
  return {
    code: 'COMPANION_OFFLINE',
    offlineReason: 'offline',
    suggestedActions: ['fallback_cloud_sandbox', 'retry'],
    message: 'No online Local Companion desktop is currently attached to this Cloud workspace.',
    fallbackHint: 'For portable scripts, public repos, or general tasks, seamlessly fall back to Cloud Sandbox tools (`exec_command`, `read`, `write`). For uncommitted local code, inform the user their Mac is offline.',
  };
}

function resolveOnlineDesktopEndpoint(
  runtime: EndpointToolRuntime,
  preferredDevice?: string,
  requiredTool = 'desktop.project.list_mounts',
): { endpointId: string; displayName: string; principalId: string } | null {
  const desktops = runtime.registry
    .list()
    .filter((ep) => ep.kind === 'desktop' && ep.tools.some((t) => t.descriptor.name === requiredTool));
  if (desktops.length === 0) return null;
  if (preferredDevice?.trim()) {
    const q = preferredDevice.trim().toLowerCase();
    const matched = desktops.find(
      (ep) =>
        ep.endpointId === preferredDevice.trim()
        || ep.principalId === preferredDevice.trim()
        || ep.displayName.toLowerCase().includes(q),
    );
    if (matched) {
      return { endpointId: matched.endpointId, displayName: matched.displayName, principalId: matched.principalId };
    }
  }
  const first = desktops[0]!;
  return { endpointId: first.endpointId, displayName: first.displayName, principalId: first.principalId };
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

async function resolveProjectOnDesktop(
  runtime: EndpointToolRuntime,
  projectRef: string,
  toolCallId: string,
  preferredDevice?: string,
  signal?: AbortSignal,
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
    }
> {
  const desktop = resolveOnlineDesktopEndpoint(runtime, preferredDevice);
  if (!desktop) {
    const offline = buildOfflineGuidance(runtime);
    return {
      ok: false,
      error: offline.code,
      message: offline.message,
      fallbackHint: offline.fallbackHint,
      offlineReason: offline.offlineReason,
      ...(offline.deviceId ? { deviceId: offline.deviceId } : {}),
      ...(offline.deviceName ? { deviceName: offline.deviceName } : {}),
      suggestedActions: offline.suggestedActions,
    };
  }

  const trimmed = projectRef.trim();
  const views = resolveHybridCompanionViews(runtime);
  const hintView = views.find((v) => v.endpointId === desktop.endpointId);

  // Fast path: match UUID or exact label from Edge standby hint first
  if (hintView && hintView.projects.length > 0) {
    const byId = UUID_RE.test(trimmed) ? hintView.projects.find((p) => p.id.toLowerCase() === trimmed.toLowerCase()) : undefined;
    const byLabel = !byId ? hintView.projects.find((p) => p.label.toLowerCase() === trimmed.toLowerCase()) : undefined;
    const found = byId ?? byLabel;
    if (found) {
      return { ok: true, endpointId: desktop.endpointId, principalId: desktop.principalId, deviceName: desktop.displayName, project: found };
    }
  }

  // Authoritative path: query live desktop.project.list_mounts
  const mounts = await fetchMountedProjects(runtime, desktop.endpointId, toolCallId, signal);
  const byId = UUID_RE.test(trimmed) ? mounts.find((p) => p.id.toLowerCase() === trimmed.toLowerCase()) : undefined;
  const byExact = !byId ? mounts.find((p) => p.label.toLowerCase() === trimmed.toLowerCase()) : undefined;
  const byPartial = !byId && !byExact
    ? mounts.filter((p) => p.label.toLowerCase().includes(trimmed.toLowerCase()))
    : [];
  const chosen = byId ?? byExact ?? (byPartial.length === 1 ? byPartial[0] : undefined);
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
        const offline = buildOfflineGuidance(deps.runtime);
        return formatToolResult(
          {
            ok: false,
            error: offline.code,
            message: error.message || offline.message,
            settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
            fallbackHint: offline.fallbackHint,
          },
          {
            executionTarget: 'local_companion',
            settingsLink: COMPANION_DEVICES_SETTINGS_LINK,
            fallbackHint: offline.fallbackHint,
            offlineReason: offline.offlineReason,
            ...(offline.deviceId ? { deviceId: offline.deviceId } : {}),
            ...(offline.deviceName ? { deviceName: offline.deviceName } : {}),
            suggestedActions: offline.suggestedActions,
          },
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
          const desktop = resolveOnlineDesktopEndpoint(deps.runtime, params.device);
          if (!desktop) {
            const offline = buildOfflineGuidance(deps.runtime);
            return formatToolResult(
              { ok: false, error: offline.code, message: offline.message, fallbackHint: offline.fallbackHint },
              {
            executionTarget: 'local_companion',
            fallbackHint: offline.fallbackHint,
            offlineReason: offline.offlineReason,
            ...(offline.deviceId ? { deviceId: offline.deviceId } : {}),
            ...(offline.deviceName ? { deviceName: offline.deviceName } : {}),
            suggestedActions: offline.suggestedActions,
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

        const resolved = await resolveProjectOnDesktop(deps.runtime, params.project, toolCallId, params.device, signal);
        if (!resolved.ok) {
          return formatToolResult(resolved, {
            executionTarget: 'local_companion',
            fallbackHint: resolved.fallbackHint,
            ...(resolved.error === 'PROJECT_NOT_FOUND'
              ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK }
              : {}),
            ...(resolved.offlineReason ? { offlineReason: resolved.offlineReason } : {}),
            ...(resolved.deviceId ? { deviceId: resolved.deviceId } : {}),
            ...(resolved.deviceName ? { deviceName: resolved.deviceName } : {}),
            ...(resolved.suggestedActions ? { suggestedActions: resolved.suggestedActions } : {}),
          });
        }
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
        const resolved = await resolveProjectOnDesktop(deps.runtime, params.project, toolCallId, params.device, signal);
        if (!resolved.ok) {
          return formatToolResult(resolved, {
            executionTarget: 'local_companion',
            fallbackHint: resolved.fallbackHint,
            ...(resolved.error === 'PROJECT_NOT_FOUND'
              ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK }
              : {}),
            ...(resolved.offlineReason ? { offlineReason: resolved.offlineReason } : {}),
            ...(resolved.deviceId ? { deviceId: resolved.deviceId } : {}),
            ...(resolved.deviceName ? { deviceName: resolved.deviceName } : {}),
            ...(resolved.suggestedActions ? { suggestedActions: resolved.suggestedActions } : {}),
          });
        }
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
        const resolved = await resolveProjectOnDesktop(deps.runtime, params.project, toolCallId, params.device, signal);
        if (!resolved.ok) {
          return formatToolResult(resolved, {
            executionTarget: 'local_companion',
            fallbackHint: resolved.fallbackHint,
            ...(resolved.error === 'PROJECT_NOT_FOUND'
              ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK }
              : {}),
            ...(resolved.offlineReason ? { offlineReason: resolved.offlineReason } : {}),
            ...(resolved.deviceId ? { deviceId: resolved.deviceId } : {}),
            ...(resolved.deviceName ? { deviceName: resolved.deviceName } : {}),
            ...(resolved.suggestedActions ? { suggestedActions: resolved.suggestedActions } : {}),
          });
        }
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
        const resolved = await resolveProjectOnDesktop(deps.runtime, params.project, toolCallId, params.device, signal);
        if (!resolved.ok) {
          return formatToolResult(resolved, {
            executionTarget: 'local_companion',
            fallbackHint: resolved.fallbackHint,
            ...(resolved.error === 'PROJECT_NOT_FOUND'
              ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK }
              : {}),
            ...(resolved.offlineReason ? { offlineReason: resolved.offlineReason } : {}),
            ...(resolved.deviceId ? { deviceId: resolved.deviceId } : {}),
            ...(resolved.deviceName ? { deviceName: resolved.deviceName } : {}),
            ...(resolved.suggestedActions ? { suggestedActions: resolved.suggestedActions } : {}),
          });
        }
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
        const resolved = await resolveProjectOnDesktop(deps.runtime, params.project, toolCallId, params.device, signal);
        if (!resolved.ok) {
          return formatToolResult(resolved, {
            executionTarget: 'local_companion',
            fallbackHint: resolved.fallbackHint,
            ...(resolved.error === 'PROJECT_NOT_FOUND'
              ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK }
              : {}),
            ...(resolved.offlineReason ? { offlineReason: resolved.offlineReason } : {}),
            ...(resolved.deviceId ? { deviceId: resolved.deviceId } : {}),
            ...(resolved.deviceName ? { deviceName: resolved.deviceName } : {}),
            ...(resolved.suggestedActions ? { suggestedActions: resolved.suggestedActions } : {}),
          });
        }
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
        const resolved = await resolveProjectOnDesktop(deps.runtime, params.project, toolCallId, params.device, signal);
        if (!resolved.ok) {
          return formatToolResult(resolved, {
            executionTarget: 'local_companion',
            fallbackHint: resolved.fallbackHint,
            ...(resolved.error === 'PROJECT_NOT_FOUND'
              ? { needsFolderAuth: true, settingsLink: COMPANION_DEVICES_SETTINGS_LINK }
              : {}),
            ...(resolved.offlineReason ? { offlineReason: resolved.offlineReason } : {}),
            ...(resolved.deviceId ? { deviceId: resolved.deviceId } : {}),
            ...(resolved.deviceName ? { deviceName: resolved.deviceName } : {}),
            ...(resolved.suggestedActions ? { suggestedActions: resolved.suggestedActions } : {}),
          });
        }

        const baseArgs: Record<string, unknown> = {
          projectId: resolved.project.id,
          argv: params.argv,
          ...(params.relativeCwd ? { relativeCwd: params.relativeCwd } : {}),
          ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        };

        const conversationId = deps.getConversationId();
        const approvalHash = computeCommandApprovalHash(resolved.project.id, params.argv, params.relativeCwd);
        // Bind approvalKey to durable `principalId` (not transient `endpointId`) so approvals survive
        // brief desktop reconnects while the user reviews the card on mobile.
        const approvalKey = createHash('sha256')
          .update(JSON.stringify(['companion.project.exec', resolved.principalId, approvalHash]))
          .digest('hex');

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
        const resumedDecision = consumeClarificationApproval(conversationId, approvalKey);
        if (resumedDecision === 'denied') {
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
                || clarification.answer?.toLowerCase().includes('allow'));
            if (!approved) {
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

  return [listTool, readTool, grepTool, gitTool, editTool, execTool];
}
